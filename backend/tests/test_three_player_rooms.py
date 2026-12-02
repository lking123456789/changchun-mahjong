"""Three-seat preparation, host removal, and actual-size match lifecycle."""
from contextlib import ExitStack
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from api import routes, websocket as ws_api
from game.room_manager import RoomManager


@pytest.fixture
def manager(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(ws_api, 'room_manager', manager)
    for name in ('_connections', '_ai_takeover_tasks'):
        monkeypatch.setattr(ws_api, name, {})
    for name in ('_turn_drivers', '_turn_resume_requested', '_claim_window_active'):
        monkeypatch.setattr(ws_api, name, set())
    return manager


@pytest.fixture
def client(manager):
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    app.include_router(ws_api.router)
    with TestClient(app) as client:
        yield client


def fill_humans(manager, room):
    for index in range(1, room.seat_count):
        manager.join_room(room.id, f'friend{index}')
    for pid in room.preparation_required_ids:
        manager.set_preparation_ready(room.id, pid, True)


def receive(socket, kind):
    for _ in range(20):
        payload = socket.receive_json()
        if payload['type'] == kind:
            return payload
    pytest.fail(f'Missing {kind}')


def test_new_room_defaults_zero_and_create_three_seats(client, manager):
    default = client.post('/api/rooms', json={'player_id': 'host'}).json()
    assert default['starting_score'] == 0 and default['max_players'] == 4
    data = client.post('/api/rooms', json={'player_id': 'host', 'seat_count': 3}).json()
    assert data['seat_count'] == data['max_players'] == data['settings']['seat_count'] == 3
    assert len(data['seats']) == 3 and data['occupied_count'] == 1
    assert manager.require_room(data['id']).seats == ['host', None, None]


@pytest.mark.parametrize('count', [0, 2, 5, True, '3', None])
def test_seat_count_validation_is_atomic(client, manager, count):
    assert client.post('/api/rooms', json={'player_id': 'host', 'seat_count': count}).status_code in (400, 422)
    room = manager.create_room(player_id='host')
    response = client.patch(f'/api/rooms/{room.id}/settings',
                            json={'player_id': 'host', 'seat_count': count, 'starting_score': 500})
    assert response.status_code in (400, 422)
    assert room.starting_score == 0 and room.seat_count == 4


def test_north_human_moves_into_empty_seat_and_can_restore_north(client, manager):
    room = manager.create_room(player_id='host')
    fill_humans(manager, room)
    manager.remove_player(room.id, 'friend1')
    manager.set_preparation_ready(room.id, 'friend2', True)
    manager.set_preparation_ready(room.id, 'friend3', True)
    response = client.patch(f'/api/rooms/{room.id}/settings', json={'player_id': 'host', 'seat_count': 3})
    assert response.status_code == 200
    assert room.seats == ['host', 'friend3', 'friend2']
    assert not room.preparation_ready_ids and room.host_id == 'host'
    assert set(room.next_round_required_ids) == {'host', 'friend2', 'friend3'}
    assert client.patch(f'/api/rooms/{room.id}/settings', json={'player_id':'host', 'seat_count':4}).status_code == 200
    assert room.seats == ['host', 'friend3', 'friend2', None]
    assert client.post(f'/api/rooms/{room.id}/join', json={'player_id': 'friend1'}).status_code == 200


def test_full_four_humans_must_remove_one_without_any_partial_mutation(client, manager):
    room = manager.create_room(player_id='host')
    fill_humans(manager, room)
    before = room.to_dict()
    response = client.patch(f'/api/rooms/{room.id}/settings',
                            json={'player_id':'host', 'seat_count':3, 'circles':8, 'starting_score':500})
    assert response.status_code == 400 and '四位真人' in response.json()['detail']
    assert before == room.to_dict()


@pytest.mark.parametrize('north_is_host', [False, True])
def test_closing_north_replaces_bot_to_preserve_every_human(manager, north_is_host):
    room = manager.create_room(player_id='host')
    manager.add_bot(room.id, 'host', 1)
    manager.join_room(room.id, 'friend1')
    manager.join_room(room.id, 'friend2')
    if north_is_host:
        room.seats[0], room.seats[3] = room.seats[3], room.seats[0]
    manager.update_settings(room.id, 'host', seat_count=3)
    assert len(room.seats) == 3 and set(room.seats) == {'host', 'friend1', 'friend2'}
    assert room.host_id == 'host' and set(room.human_players) == set(room.seats)


def test_closing_bot_north_does_not_move_other_seats(manager):
    room = manager.create_room(player_id='host')
    manager.join_room(room.id, 'friend')
    manager.add_bot(room.id, 'host', 3)
    manager.update_settings(room.id, 'host', seat_count=3)
    assert room.seats == ['host', 'friend', None]
    manager.add_bot(room.id, 'host', 2)
    with pytest.raises(ValueError):
        manager.add_bot(room.id, 'host', 3)


def test_bot_identity_does_not_duplicate_after_seat_changes(manager):
    room = manager.create_room(player_id='host')
    manager.add_bot(room.id, 'host', 1)
    room.seats = ['host', None, 'ai_player_1', None]
    manager.add_bot(room.id, 'host', 1)
    assert len([pid for pid in room.seats if pid]) == len({pid for pid in room.seats if pid})


@pytest.mark.parametrize('actor', ['friend1', 'stranger', None])
def test_only_host_can_change_size_or_remove_players(client, manager, actor):
    room = manager.create_room(player_id='host')
    fill_humans(manager, room)
    assert client.patch(f'/api/rooms/{room.id}/settings', json={'player_id':actor, 'seat_count':3}).status_code in (403, 422)
    query = '' if actor is None else f'?player_id={actor}'
    assert client.delete(f'/api/rooms/{room.id}/players/friend1{query}').status_code in (403, 422)
    assert room.seat_count == 4 and len(room.seats) == 4


def test_host_can_kick_human_or_bot_but_not_self_and_clears_pending_lists(client, manager):
    room = manager.create_room(player_id='host')
    manager.join_room(room.id, 'friend')
    manager.join_room(room.id, 'other')
    manager.add_bot(room.id, 'host', 3)
    room.rematch_required_ids = ['host', 'friend', 'other']
    room.rematch_returned_ids = {'host', 'other'}
    room.preparation_ready_ids = {'friend', 'other'}
    assert client.delete(f'/api/rooms/{room.id}/players/host?player_id=host').status_code == 400
    response = client.delete(f'/api/rooms/{room.id}/players/friend?player_id=host')
    assert response.status_code == 200
    assert room.seats == ['host', None, 'other', 'ai_player_3']
    assert room.kicked_player_ids == {'friend'} and not room.preparation_ready_ids
    assert room.rematch_required_ids == ['host', 'other']
    assert 'friend' not in room.human_players
    assert client.post(f'/api/rooms/{room.id}/join', json={'player_id':'friend'}).status_code == 403
    assert client.delete(f'/api/rooms/{room.id}/players/ai_player_3?player_id=host').status_code == 200
    assert 'ai_player_3' not in room.kicked_player_ids
    other_room = manager.create_room(player_id='someone')
    assert client.post(f'/api/rooms/{other_room.id}/join', json={'player_id':'friend'}).status_code == 200


def test_rematch_link_cannot_restore_a_kicked_player(manager):
    old = manager.create_room(player_id='host')
    manager.join_room(old.id, 'guest')
    old.status, old.dealer_advances = 'ended', 4
    fresh = manager.rematch_room(old.id, 'host')
    manager.kick_player(fresh.id, 'host', 'guest')
    with pytest.raises(PermissionError):
        manager.rematch_room(old.id, 'guest')
    assert fresh.rematch_required_ids == ['host']
    assert fresh.rematch_returned_ids == {'host'}


def test_legacy_unmanaged_room_still_requires_actual_host_for_kick(manager):
    room = manager.create_room()
    manager.join_room(room.id, 'host')
    manager.join_room(room.id, 'guest')
    with pytest.raises(PermissionError):
        manager.kick_player(room.id, 'stranger', 'guest')
    assert 'guest' in room.seats


@pytest.mark.parametrize('status,round_number', [('playing',1), ('ended',1), ('waiting',1)])
def test_started_match_cannot_remove_players_or_resize(manager, status, round_number):
    room = manager.create_room(player_id='host')
    fill_humans(manager, room)
    room.status, room.round_number = status, round_number
    with pytest.raises(ValueError):
        manager.kick_player(room.id, 'host', 'friend1')
    with pytest.raises(ValueError):
        manager.update_settings(room.id, 'host', seat_count=3)
    assert set(room.seats) == {'host', 'friend1', 'friend2', 'friend3'}


def test_kick_disconnects_existing_socket_and_rejects_reconnect(client, manager):
    room = manager.create_room(player_id='host')
    manager.join_room(room.id, 'guest')
    with client.websocket_connect(f'/ws/{room.id}/guest') as socket:
        receive(socket, 'room_update')
        assert client.delete(f'/api/rooms/{room.id}/players/guest?player_id=host').status_code == 200
        assert '房主' in receive(socket, 'kicked')['message']
        with pytest.raises(WebSocketDisconnect):
            socket.receive_json()
        assert 'guest' not in ws_api._connections.get(room.id, {})
    with client.websocket_connect(f'/ws/{room.id}/guest') as socket:
        assert receive(socket, 'kicked')
        with pytest.raises(WebSocketDisconnect):
            socket.receive_json()


@pytest.mark.asyncio
async def test_kicked_identity_cannot_send_stale_actions(manager):
    room = manager.create_room(player_id='host')
    manager.join_room(room.id, 'guest')
    manager.kick_player(room.id, 'host', 'guest')
    socket = AsyncMock()
    await ws_api._handle_message(room.id, 'guest', socket, {'type':'set_player_controls', 'auto_play':True})
    assert socket.send_json.call_args.args[0]['type'] == 'kicked'
    assert 'guest' not in room.player_controls


def test_three_player_start_requires_all_guests_ready_and_private_seat_order(client, manager, monkeypatch):
    room = manager.create_room(player_id='host', seat_count=3)
    manager.join_room(room.id, 'friend1')
    manager.join_room(room.id, 'friend2')
    assert client.post(f'/api/rooms/{room.id}/start', json={'player_id':'host'}).status_code == 400
    for pid in ('friend1', 'friend2'):
        manager.set_preparation_ready(room.id, pid, True)
    monkeypatch.setattr('game.room_manager.random.choice', lambda orders: ('friend2', 'host', 'friend1'))
    assert client.post(f'/api/rooms/{room.id}/start', json={'player_id':'host'}).status_code == 200
    assert room.seats == ['friend2', 'host', 'friend1'] and set(room.cumulative_scores.values()) == {0}
    assert client.post(f'/api/rooms/{room.id}/join', json={'player_id':'fourth'}).status_code == 400
    with ExitStack() as stack:
        for index, pid in enumerate(room.seats):
            socket = stack.enter_context(client.websocket_connect(f'/ws/{room.id}/{pid}'))
            state = receive(socket, 'game_state')['state']
            assert state['seat_count'] == 3 and len(state['players']) == 3
            assert state['players'][index]['hand']['tiles'] == room.game_state.players[index].hand
            for other in range(3):
                if other != index:
                    assert state['players'][other]['hand']['hidden'] is True


@pytest.mark.asyncio
async def test_three_dealer_changes_complete_circle_and_rematch_retains_three(manager):
    room = manager.create_room(player_id='host', seat_count=3)
    fill_humans(manager, room)
    for hand in range(3):
        if hand == 0:
            game = manager.start_game(room.id, 'host')
        else:
            for pid in room.next_round_required_ids:
                game = manager.ready_next_round(room.id, pid, room.round_number)
        game.phase = 'ended'
        game._pay_all(0, 1, '下蛋')
        await ws_api._handle_game_over(room.id)
        assert len(room.hand_results) == hand + 1
        assert len(room.hand_results[-1]['settlement']['rows']) == 3
        assert sum(room.last_chip_changes.values()) == 0
    assert room.completed_circles == 1 and room.match_complete and room.completed_at is not None
    assert room.round_wind_idx == 1
    fresh = manager.rematch_room(room.id, 'host')
    assert fresh.seat_count == 3 and len(fresh.seats) == 3 and fresh.starting_score == 0
    assert set(fresh.seats) == set(room.seats) and not fresh.hand_results


@pytest.mark.asyncio
async def test_three_player_win_uses_actual_count_and_conserves_scores(manager):
    room = manager.create_room(player_id='host', seat_count=3)
    fill_humans(manager, room)
    game = manager.start_game(room.id, 'host')
    game.winner = game.players[1].id
    game.dealer_idx = 0
    game.phase, game.win_type, game.win_ron, game.han_total = 'ended', '摸宝胡', False, 8
    await ws_api._handle_game_over(room.id)
    assert [room.last_chip_changes[p.id] for p in game.players] == [-16, 24, -8]
    assert sum(room.cumulative_scores.values()) == 0
    assert len(room.results()['players']) == 3


def test_three_player_four_circle_shuffle_boundary_is_twelve_dealer_changes(manager):
    room = manager.create_room(player_id='host', seat_count=3, circles=8)
    fill_humans(manager, room)
    original = list(room.seats)
    for advances in (3, 6, 9, 11):
        room.dealer_advances = advances
        room.queue_seat_shuffle()
        assert room.next_seats is None
    room.dealer_advances = 12
    room.queue_seat_shuffle()
    assert len(room.next_seats) == 3 and room.next_seats != original
    assert set(room.next_seats) == set(original) and room.completed_circles == 4
    before = list(room.next_seats)
    room.queue_seat_shuffle()
    assert room.next_seats == before
