"""Only completed in-memory records are evicted at the one-percent budget."""
from datetime import datetime, timedelta
from pathlib import PurePosixPath
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from api import routes, websocket as ws_api
from game import history_memory
from game.room_manager import RoomManager


def completed(manager, age=0, payload=2048):
    room = manager.create_room(player_id='host')
    room.status = 'ended'
    room.dealer_advances = 4
    room.completed_at = datetime(2026, 1, 1) + timedelta(seconds=age)
    room.hand_results = [{'round_number':1, 'test_payload':'x' * payload}]
    return room


def test_default_budget_is_exactly_one_percent_of_ram(monkeypatch):
    monkeypatch.setattr(history_memory, 'memory_capacity_bytes', lambda: 32 * 1024**3)
    assert history_memory.HISTORY_MEMORY_FRACTION == 0.01
    manager = RoomManager()
    assert manager.history_budget_bytes == int(32 * 1024**3 * 0.01)


def test_actual_host_memory_is_detected_without_optional_dependencies():
    assert history_memory.memory_capacity_bytes() > 128 * 1024**2
    assert history_memory.history_budget() > 0


@pytest.mark.parametrize('limit,expected', [('2147483648', 2 * 1024**3), ('max', 16 * 1024**3),
                                          ('9223372036854771712', 16 * 1024**3)])
def test_linux_container_limit_caps_physical_ram(monkeypatch, limit, expected):
    content = {'/proc/self/cgroup': '0::/app\n', '/sys/fs/cgroup/app/memory.max': limit}
    class FakePath(PurePosixPath):
        def read_text(self, **kwargs):
            if str(self) not in content:
                raise FileNotFoundError(str(self))
            return content[str(self)]
    monkeypatch.setattr(history_memory, 'Path', FakePath)
    monkeypatch.setattr(history_memory, 'os', SimpleNamespace(name='posix', sysconf=lambda key:
                        16 * 1024**3 // 4096 if key == 'SC_PHYS_PAGES' else 4096))
    assert history_memory.memory_capacity_bytes() == expected


def test_memory_estimate_counts_records_and_completed_game_but_not_active_wall():
    manager = RoomManager()
    room = manager.create_room(player_id='host')
    assert manager.history_memory_bytes() == 0
    room.hand_results = [{'tile':'3m', 'score':200}]
    small = manager.history_memory_bytes()
    room.hand_results.append({'payload':'x' * 10000})
    assert manager.history_memory_bytes() >= small + 10000
    room.status, room.dealer_advances = 'ended', 4
    assert manager.history_memory_bytes() > history_memory._deep_size(room.hand_results, set())


def test_oldest_completed_match_evicted_first_not_oldest_created():
    manager = RoomManager()
    newest = completed(manager, age=30)
    oldest = completed(manager, age=10)
    middle = completed(manager, age=20)
    manager.history_budget_bytes = manager.history_memory_bytes() - history_memory.history_size(oldest)
    assert manager.prune_history() == [oldest.id]
    assert manager.get_room(newest.id) is newest and manager.get_room(middle.id) is middle
    assert manager.get_room(oldest.id) is None
    assert oldest.game_state is None and oldest.hand_results == [] and oldest.status == 'expired'
    assert manager.history_memory_bytes() <= manager.history_budget_bytes


def test_playing_waiting_and_incomplete_match_history_is_protected_even_over_budget():
    manager = RoomManager(history_budget_bytes=1)
    active = manager.create_room(player_id='active')
    active.status = 'playing'
    active.hand_results = [{'payload':'a' * 10000}]
    between = manager.create_room(player_id='between', circles=8)
    between.status, between.dealer_advances = 'ended', 4
    between.hand_results = [{'payload':'b' * 10000}]
    waiting = manager.create_room(player_id='waiting')
    old = completed(manager)
    assert manager.prune_history() == [old.id]
    assert set(manager._rooms) == {active.id, between.id, waiting.id}
    assert active.hand_results and between.hand_results
    assert manager.history_memory_bytes() > manager.history_budget_bytes


def test_new_manager_does_not_restore_old_records():
    old_manager = RoomManager()
    room = completed(old_manager)
    fresh_manager = RoomManager()
    assert fresh_manager.get_rooms() == [] and fresh_manager.get_room(room.id) is None


@pytest.mark.asyncio
async def test_eviction_closes_connections_cancels_grace_tasks_and_releases_registry(monkeypatch):
    manager = RoomManager(history_budget_bytes=1)
    room = completed(manager)
    socket = AsyncMock()
    task = SimpleNamespace(cancel=lambda: cancelled.append(True))
    cancelled = []
    monkeypatch.setattr(ws_api, 'room_manager', manager)
    monkeypatch.setattr(ws_api, '_connections', {room.id:{'host':socket}})
    monkeypatch.setattr(ws_api, '_ai_takeover_tasks', {f'{room.id}:host':task})
    for name in ('_turn_drivers','_turn_resume_requested','_claim_window_active'):
        monkeypatch.setattr(ws_api, name, {room.id})
    assert await ws_api._prune_completed_history() == [room.id]
    assert not ws_api._connections and not ws_api._ai_takeover_tasks
    assert not ws_api._turn_drivers and not ws_api._claim_window_active
    assert cancelled and socket.close.await_count == 1
    assert socket.send_json.call_args.args[0]['type'] == 'history_expired'


def test_real_socket_receives_expiration_and_api_no_longer_exposes_history(monkeypatch):
    manager = RoomManager()
    room = completed(manager)
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(ws_api, 'room_manager', manager)
    monkeypatch.setattr(ws_api, '_connections', {})
    monkeypatch.setattr(ws_api, '_ai_takeover_tasks', {})
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    app.include_router(ws_api.router)
    with TestClient(app) as client:
        with client.websocket_connect(f'/ws/{room.id}/host') as socket:
            assert socket.receive_json()['type'] == 'match_archived'
            assert socket.receive_json()['type'] == 'room_update'
            manager.history_budget_bytes = 1
            assert client.get('/api/rooms').json() == []
            assert socket.receive_json()['type'] == 'history_expired'
            with pytest.raises(WebSocketDisconnect):
                socket.receive_json()
            assert client.get(f'/api/rooms/{room.id}/results').status_code == 404
    assert not ws_api._connections
