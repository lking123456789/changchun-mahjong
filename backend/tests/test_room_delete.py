"""Manual host deletion uses synthetic, isolated rooms only."""
from unittest.mock import AsyncMock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from api import routes, websocket as ws
from game.room_manager import RoomManager


@pytest.fixture
def setup(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(ws, 'room_manager', manager)
    monkeypatch.setattr(ws, '_connections', {})
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    with TestClient(app) as client:
        yield manager, client


@pytest.mark.parametrize('status', ['waiting', 'ended'])
def test_host_delete_releases_data_and_connections(setup, status):
    manager, client = setup
    room = manager.create_room('synthetic', 'host')
    room.status = status
    room.hand_results.append({'synthetic': True})
    socket = AsyncMock()
    ws._connections[room.id] = {'guest': socket}
    response = client.delete(f'/api/rooms/{room.id}?player_id=host')
    assert response.status_code == 200
    assert manager.get_room(room.id) is None
    assert not room.hand_results and room.game_state is None
    assert room.status == 'expired'
    assert room.id not in ws._connections
    assert socket.send_json.call_args.args[0]['type'] == 'history_expired'
    socket.close.assert_awaited_once()
    assert client.get(f'/api/rooms/{room.id}').status_code == 404


def test_guest_cannot_delete_and_playing_host_cannot_delete(setup):
    manager, client = setup
    room = manager.create_room('synthetic', 'host')
    assert client.delete(f'/api/rooms/{room.id}?player_id=guest').status_code == 403
    assert manager.get_room(room.id) is room
    room.status = 'playing'
    assert client.delete(f'/api/rooms/{room.id}?player_id=host').status_code == 400
    assert manager.get_room(room.id) is room


def test_missing_and_unowned_rooms(setup):
    manager, client = setup
    assert client.delete('/api/rooms/missing?player_id=host').status_code == 404
    room = manager.create_room('synthetic')
    assert client.delete(f'/api/rooms/{room.id}?player_id=host').status_code == 403
