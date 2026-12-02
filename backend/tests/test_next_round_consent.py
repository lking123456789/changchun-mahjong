"""All seated humans consent before a completed hand can be replaced."""
import asyncio
from copy import deepcopy
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import routes, websocket as api
from game.room_manager import RoomManager


class Socket:
    def __init__(self):
        self.messages = []

    async def send_json(self, payload):
        self.messages.append(deepcopy(payload))


@pytest.fixture
def table(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(api, 'room_manager', manager)
    room = manager.create_room('continue', 'host', circles=8, starting_score=500)
    manager.join_room(room.id, 'friend')
    manager.add_bot(room.id, 'host', 2)
    manager.add_bot(room.id, 'host', 3)
    manager.set_preparation_ready(room.id, 'friend', True)
    manager.start_game(room.id, 'host')
    room.game_state.phase = 'ended'
    room.status = 'ended'
    sockets = {'host': Socket(), 'friend': Socket(), 'spectator': Socket()}
    monkeypatch.setattr(api, '_connections', {room.id: sockets})
    monkeypatch.setattr(api, '_send_action_required', AsyncMock())
    monkeypatch.setattr(api, '_run_ai_turn', AsyncMock())
    return manager, room, sockets


def test_each_human_confirms_once_preserving_ended_hand_until_last_vote(table):
    manager, room, _ = table
    ended = room.game_state
    hand = deepcopy(ended.to_dict())
    scores = dict(room.cumulative_scores)
    assert manager.ready_next_round(room.id, 'friend', 1) is None
    assert room.next_round_ready_ids == {'friend'}
    assert manager.ready_next_round(room.id, 'friend', 1) is None
    assert room.game_state is ended and ended.to_dict() == hand
    assert room.cumulative_scores == scores and room.round_number == 1
    info = room.match_info()
    assert set(info['next_round_required_ids']) == {'host', 'friend'}
    assert info['next_round_ready_ids'] == ['friend']
    new_game = manager.ready_next_round(room.id, 'host', 1)
    assert new_game is room.game_state and new_game is not ended
    assert room.status == 'playing' and room.round_number == 2
    assert not room.next_round_ready_ids and room.cumulative_scores == scores


def test_offline_ai_controlled_human_is_not_automatically_ready(table):
    manager, room, _ = table
    next(player for player in room.game_state.players if player.id == 'friend').is_ai = True
    assert manager.ready_next_round(room.id, 'host', 1) is None
    assert room.status == 'ended'
    assert set(room.next_round_required_ids) == {'host', 'friend'}
    assert 'friend' not in room.next_round_ready_ids
    assert manager.ready_next_round(room.id, 'friend', 1) is not None


@pytest.mark.parametrize('pid', ['spectator', 'ai_player_2', 'unknown'])
def test_only_seated_humans_can_vote(table, pid):
    manager, room, _ = table
    with pytest.raises(PermissionError):
        manager.ready_next_round(room.id, pid, 1)
    assert not room.next_round_ready_ids and room.status == 'ended'


@pytest.mark.parametrize('round_number', [None, 0, 2, '1', True, [], {}])
def test_stale_or_malformed_round_cannot_vote(table, round_number):
    manager, room, _ = table
    with pytest.raises(ValueError):
        manager.ready_next_round(room.id, 'host', round_number)
    assert not room.next_round_ready_ids and room.round_number == 1


def test_late_click_cannot_vote_for_a_later_hand(table):
    manager, room, _ = table
    manager.ready_next_round(room.id, 'host', 1)
    manager.ready_next_round(room.id, 'friend', 1)
    room.status = 'ended'
    room.game_state.phase = 'ended'
    with pytest.raises(ValueError):
        manager.ready_next_round(room.id, 'host', 1)
    assert not room.next_round_ready_ids


def test_final_match_rejects_continuation(table):
    manager, room, _ = table
    room.dealer_advances = room.circles * 4
    with pytest.raises(ValueError, match='圈数'):
        manager.ready_next_round(room.id, 'host', 1)
    assert not room.next_round_ready_ids


def test_rest_start_and_direct_start_cannot_bypass_votes(table):
    manager, room, _ = table
    manager.ready_next_round(room.id, 'host', 1)
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    with TestClient(app) as client:
        response = client.post(f'/api/rooms/{room.id}/start', json={'player_id': 'host'})
        assert response.status_code == 400
        assert '所有真人' in response.json()['detail']
        result = client.get(f'/api/rooms/{room.id}').json()
        assert result['next_round_ready_ids'] == ['host']
        assert set(result['next_round_required_ids']) == {'host', 'friend'}
    with pytest.raises(ValueError):
        manager.start_game(room.id, 'host')
    assert room.status == 'ended' and room.round_number == 1


def test_first_start_still_requires_host():
    manager = RoomManager()
    room = manager.create_room('first', 'host')
    manager.join_room(room.id, 'friend')
    for seat in (2, 3):
        manager.add_bot(room.id, 'host', seat)
    with pytest.raises(PermissionError):
        manager.start_game(room.id, 'friend')
    manager.set_preparation_ready(room.id, 'friend', True)
    assert manager.start_game(room.id, 'host') is room.game_state


def test_single_human_with_bots_starts_after_own_confirmation():
    manager = RoomManager()
    room = manager.create_room('solo', 'host')
    for seat in (1, 2, 3):
        manager.add_bot(room.id, 'host', seat)
    manager.start_game(room.id, 'host')
    room.status = room.game_state.phase = 'ended'
    assert manager.ready_next_round(room.id, 'host', 1) is room.game_state
    assert room.round_number == 2 and not room.next_round_ready_ids


@pytest.mark.asyncio
async def test_votes_broadcast_progress_and_last_human_starts(table):
    _, room, sockets = table
    await api._handle_message(room.id, 'host', sockets['host'], {'type': 'restart_game', 'round_number': 1})
    for socket in sockets.values():
        progress = socket.messages[-1]
        assert progress['type'] == 'next_round_ready'
        assert progress['next_round_ready_ids'] == ['host']
        assert set(progress['next_round_required_ids']) == {'host', 'friend'}
        assert progress['round_number'] == 1
    assert room.status == 'ended'
    await api._handle_message(room.id, 'friend', sockets['friend'], {'type': 'restart_game', 'round_number': 1})
    assert room.round_number == 2
    for socket in sockets.values():
        states = [m['state'] for m in socket.messages if m['type'] == 'game_state']
        assert states[-1]['round_number'] == 2 and states[-1]['next_round_ready_ids'] == []


@pytest.mark.asyncio
async def test_simultaneous_votes_start_once_and_never_send_old_state_after_new(table):
    _, room, sockets = table
    # Yield during sends to exercise interleaved transports.
    for socket in sockets.values():
        original = socket.send_json
        async def delayed(payload, send=original):
            await asyncio.sleep(0)
            await send(payload)
        socket.send_json = delayed
    await asyncio.gather(*(api._handle_message(room.id, pid, sockets[pid],
        {'type': 'restart_game', 'round_number': 1}) for pid in ['friend', 'host', 'host']))
    assert room.round_number == 2 and not room.next_round_ready_ids
    for socket in sockets.values():
        rounds = [m['state']['round_number'] for m in socket.messages if m['type'] == 'game_state']
        assert rounds == sorted(rounds) and rounds.count(2) == 1
