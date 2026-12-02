from fastapi.testclient import TestClient
from main import app
from api import routes
from game.room_manager import RoomManager


def test_room_score_responses_cannot_be_stored_by_browser_http_cache(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    with TestClient(app) as client:
        created = client.post('/api/rooms', json={'player_id':'qa-host'})
        room_id = created.json()['id']
        assert created.headers['cache-control'] == 'no-store'
        for path in ['/api/rooms', f'/api/rooms/{room_id}', f'/api/rooms/{room_id}/results', '/api/rooms/missing/results']:
            assert client.get(path).headers['cache-control'] == 'no-store'


def test_static_tile_images_keep_their_normal_cache_policy():
    with TestClient(app) as client:
        response = client.get('/tiles-flat/BAMBOO_1.svg')
        assert response.status_code == 200
        assert response.headers.get('cache-control') != 'no-store'


def test_room_cleared_by_restart_closes_socket_with_a_clear_notice(monkeypatch):
    from fastapi import FastAPI
    from api import websocket
    from starlette.websockets import WebSocketDisconnect
    import pytest
    manager = RoomManager()
    monkeypatch.setattr(websocket, 'room_manager', manager)
    isolated = FastAPI()
    isolated.include_router(websocket.router)
    with TestClient(isolated) as client:
        with client.websocket_connect('/ws/cleared-room/guest') as socket:
            notice = socket.receive_json()
            assert notice['type'] == 'history_expired' and '重启' in notice['message']
            with pytest.raises(WebSocketDisconnect):
                socket.receive_json()
