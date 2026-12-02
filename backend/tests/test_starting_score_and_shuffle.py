"""Room starting balances and the four-circle seat rotation boundary."""
from contextlib import ExitStack
from copy import deepcopy
import random
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import routes, websocket as ws_api
from game import room_manager as room_module
from game.room_manager import RoomManager


@pytest.fixture
def manager(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(ws_api, 'room_manager', manager)
    monkeypatch.setattr(ws_api, '_connections', {})
    monkeypatch.setattr(ws_api, '_ai_takeover_tasks', {})
    monkeypatch.setattr(ws_api, '_turn_drivers', set())
    monkeypatch.setattr(ws_api, '_turn_resume_requested', set())
    monkeypatch.setattr(ws_api, '_claim_window_active', set())
    return manager


@pytest.fixture
def client(manager):
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    app.include_router(ws_api.router)
    with TestClient(app) as client:
        yield client


def table(manager, starting_score=2500, circles=8, bots=False):
    room = manager.create_room('test', 'host', circles, starting_score)
    for seat in range(1, 4):
        if bots:
            manager.add_bot(room.id, 'host', seat)
        else:
            manager.join_room(room.id, f'friend{seat}')
            manager.set_preparation_ready(room.id, f'friend{seat}', True)
    return room


def continue_all(manager, room):
    round_number = room.round_number
    for pid in room.next_round_required_ids:
        result = manager.ready_next_round(room.id, pid, round_number)
    return result


def receive_type(socket, kind):
    for _ in range(30):
        message = socket.receive_json()
        if message['type'] == kind:
            return message
    pytest.fail(f'No {kind} message received')


@pytest.mark.parametrize('score', [0, 2500, 1_000_000])
def test_configured_start_score_and_partial_settings(client, manager, score):
    response = client.post('/api/rooms', json={'player_id': 'host', 'starting_score': score})
    assert response.status_code == 201
    data = response.json()
    room_id = data['id']
    assert data['settings'] == {'circles': 1, 'starting_score': score, 'seat_count': 4}
    assert client.get(f'/api/rooms/{room_id}/results').json()['players'][0]['score'] == score
    data = client.patch(f'/api/rooms/{room_id}/settings', json={'player_id': 'host', 'circles': 8}).json()
    assert data['settings'] == {'circles': 8, 'starting_score': score, 'seat_count': 4}
    changed = 100 if score == 0 else 0
    data = client.patch(f'/api/rooms/{room_id}/settings', json={'player_id': 'host', 'starting_score': changed}).json()
    assert data['settings'] == {'circles': 8, 'starting_score': changed, 'seat_count': 4}
    for seat in range(1, 4):
        manager.join_room(room_id, f'friend{seat}')
        manager.set_preparation_ready(room_id, f'friend{seat}', True)
    manager.start_game(room_id, 'host')
    room = manager.get_room(room_id)
    assert list(room.cumulative_scores.values()) == [changed] * 4
    assert all(player['net_score'] == 0 for player in room.results()['players'])
    for status in ('playing', 'ended', 'waiting'):
        room.status = status
        assert client.patch(f'/api/rooms/{room_id}/settings', json={'player_id': 'host', 'starting_score': 99}).status_code == 400
    assert room.starting_score == changed


@pytest.mark.parametrize('score', [-1, 1_000_001, 1.5, True, '1000', None])
def test_invalid_starting_scores_rejected_without_partial_mutation(client, manager, score):
    assert client.post('/api/rooms', json={'player_id': 'host', 'starting_score': score}).status_code in (400, 422)
    room = manager.create_room(player_id='host')
    response = client.patch(f'/api/rooms/{room.id}/settings', json={'player_id': 'host', 'circles': 8, 'starting_score': score})
    assert response.status_code in (400, 422)
    assert room.circles == 1 and room.starting_score == 0


def test_starting_score_host_authority_and_default_compatibility(client, manager):
    room = manager.create_room(player_id='host')
    assert room.starting_score == 0
    assert client.patch(f'/api/rooms/{room.id}/settings', json={'player_id': 'guest', 'starting_score': 0}).status_code == 403
    manager.update_settings(room.id, 'host', 2)
    assert room.circles == 2 and room.starting_score == 0
    assert client.patch(f'/api/rooms/{room.id}/settings', json={'player_id': 'host', 'circles': None}).status_code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize('starting_score', [0, 2500])
async def test_payments_live_settled_net_and_next_hand_preserve_baseline(manager, starting_score):
    room = table(manager, starting_score)
    gs = manager.start_game(room.id, 'host')
    # This fixture specifically tests dealer-host payments after random seating.
    gs.dealer_idx = room.dealer_idx = room.seats.index('host')
    gs.kong_chip_transfers = {'host': 3, 'friend1': -1, 'friend2': -1, 'friend3': -1}
    assert ws_api._display_scores(room)['host'] == starting_score + 3
    assert room.cumulative_scores['host'] == starting_score
    gs.winner = 'host'
    gs.win_ron = False
    gs.win_type = '自摸'
    gs.han_total = 1
    gs.phase = 'ended'
    await ws_api._handle_game_over(room.id)
    settled = dict(room.cumulative_scores)
    assert settled['host'] == starting_score + 15
    assert all(settled[pid] == starting_score - 5 for pid in room.seats if pid != 'host')
    assert sum(settled.values()) == starting_score * 4
    assert next(p for p in room.results()['players'] if p['player_id'] == 'host')['net_score'] == 15
    assert ws_api._display_scores(room) == settled
    await ws_api._handle_game_over(room.id)
    assert room.cumulative_scores == settled
    continue_all(manager, room)
    assert room.cumulative_scores == settled


@pytest.mark.asyncio
@pytest.mark.parametrize('advances', [4, 8, 12])
async def test_one_two_three_circle_boundaries_do_not_shuffle(manager, advances):
    room = table(manager)
    room.dealer_advances = advances - 1
    room.dealer_idx = 3
    gs = manager.start_game(room.id, 'host')
    before = list(room.seats)
    gs.phase = 'ended'
    await ws_api._handle_game_over(room.id)
    assert room.dealer_advances == advances
    assert room.next_seats is None and room.seats == before


@pytest.mark.asyncio
@pytest.mark.parametrize('circles', [1, 2, 4, 8])
async def test_final_circle_never_shuffles(manager, circles):
    room = table(manager, circles=circles)
    room.dealer_advances = circles * 4 - 1
    room.dealer_idx = 3
    gs = manager.start_game(room.id, 'host')
    gs.phase = 'ended'
    await ws_api._handle_game_over(room.id)
    assert room.match_complete and room.next_seats is None
    with pytest.raises(ValueError):
        manager.start_game(room.id, 'host')


@pytest.mark.asyncio
async def test_dealer_repeat_duplicate_settlement_and_queued_history(manager, monkeypatch):
    monkeypatch.setattr(room_module.random, 'choice', random.Random(7).choice)
    room = table(manager, bots=True)
    room.dealer_advances = 15
    room.dealer_idx = 3
    gs = manager.start_game(room.id, 'host')
    gs.phase = 'ended'
    gs.dealer_idx = room.dealer_idx = 3
    repeat_winner = gs.players[3].id
    gs.winner = repeat_winner
    await ws_api._handle_game_over(room.id)
    assert room.dealer_advances == 15 and room.next_seats is None
    gs = continue_all(manager, room)
    gs.phase = 'ended'
    next_winner = next(pid for pid in room.seats if pid != repeat_winner)
    gs.winner = next_winner
    ended = deepcopy(gs.to_dict())
    old_seats = list(room.seats)
    await ws_api._handle_game_over(room.id)
    queued = list(room.next_seats)
    scores = dict(room.cumulative_scores)
    history = deepcopy(room.hand_results)
    assert queued != old_seats and sorted(queued) == sorted(old_seats)
    assert room.dealer_advances == 16 and room.next_dealer_idx == 0
    assert room.seats == old_seats and gs.to_dict() == ended
    await ws_api._handle_game_over(room.id)
    assert room.next_seats == queued and room.hand_results == history
    new_game = continue_all(manager, room)
    assert room.next_seats is None and room.seats == queued
    assert [p.id for p in new_game.players] == queued
    assert new_game.dealer_idx == room.dealer_idx == 0
    assert room.dealer_advances == 16 and room.host_id == 'host'
    assert room.cumulative_scores == scores and room.hand_results == history
    assert gs.to_dict() == ended
    results = {p['player_id']: p for p in room.results()['players']}
    assert results[repeat_winner]['wins'] == results[next_winner]['wins'] == 1
    assert all(result['wins'] == 0 for pid, result in results.items() if pid not in (repeat_winner, next_winner))


def test_legacy_ai_takeover_preserves_wins_without_rewriting_snapshots(manager):
    room = manager.create_room(starting_score=0)
    gs = manager.start_game(room.id)
    room.hand_results = [{'winner_id': 'ai_player_2', 'winner_idx': 2, 'seats': [{'player_id': 'ai_player_2'}]}]
    snapshot = deepcopy(room.hand_results)
    room.cumulative_scores['ai_player_2'] = 16
    ws_api._transfer_ai_seat(room, 2, 'replacement')
    result = next(p for p in room.results()['players'] if p['player_id'] == 'replacement')
    assert result['score'] == result['net_score'] == 16 and result['wins'] == 1
    assert room.hand_results == snapshot and gs.players[2].id == 'replacement'


def test_four_websockets_reconnect_and_receive_new_seat_private_state(client, manager, monkeypatch):
    monkeypatch.setattr(room_module.random, 'choice', random.Random(7).choice)
    room = table(manager, starting_score=0)
    room.dealer_advances = 15
    room.dealer_idx = 3
    gs = manager.start_game(room.id, 'host')
    old_seats = list(room.seats)
    with ExitStack() as stack:
        sockets = {pid: stack.enter_context(client.websocket_connect(f'/ws/{room.id}/{pid}')) for pid in old_seats}
        for socket in sockets.values():
            state = receive_type(socket, 'game_state')['state']
            assert state['starting_score'] == 0
        gs.phase = 'ended'
        gs.winner = 'host'
        client.portal.call(ws_api._handle_game_over, room.id)
        for socket in sockets.values():
            ended = receive_type(socket, 'game_over')
            assert ended['seat_shuffle_pending'] and ended['next_dealer_idx'] == 0
            assert ended['seat_shuffle_every_circles'] == 4
            assert ended['starting_score'] == 0
            assert ended['next_seats'] == room.next_seats
        # Replace one transport at the ended boundary; metadata and old seats survive reconnect.
        reconnect = stack.enter_context(client.websocket_connect(f'/ws/{room.id}/friend1'))
        sockets['friend1'] = reconnect
        restored_state = receive_type(reconnect, 'game_state')['state']
        restored_end = receive_type(reconnect, 'game_over')
        assert [p['id'] for p in restored_state['players']] == old_seats
        assert restored_end['is_reconnect'] and restored_end['next_seats'] == room.next_seats
        next_seats = list(room.next_seats)
        round_number = room.round_number
        for pid in old_seats[:-1]:
            sockets[pid].send_json({'type': 'restart_game', 'round_number': round_number})
            for socket in sockets.values():
                state = receive_type(socket, 'game_state')['state']
                assert state['phase'] == 'ended'
                assert [p['id'] for p in state['players']] == old_seats
                receive_type(socket, 'next_round_ready')
        sockets[old_seats[-1]].send_json({'type': 'restart_game', 'round_number': round_number})
        for pid, socket in sockets.items():
            state = receive_type(socket, 'game_state')['state']
            assert [p['id'] for p in state['players']] == next_seats
            assert not state['seat_shuffle_pending'] and state['next_seats'] is None
            assert state['dealer_idx'] == 0 and state['host_id'] == 'host'
            assert [p['id'] for p in state['players'] if not p['hand']['hidden']] == [pid]
            assert state['starting_score'] == 0
        action = receive_type(sockets[next_seats[0]], 'action_required')
        assert action['player_idx'] == 0 and 'discard' in action['actions']
        assert next(p for p in room.results()['players'] if p['player_id'] == 'host')['wins'] == 1
        # A fresh connection after the shuffle sees its own new seat and baseline too.
        after = stack.enter_context(client.websocket_connect(f'/ws/{room.id}/friend2'))
        after_state = receive_type(after, 'game_state')['state']
        assert [p['id'] for p in after_state['players'] if not p['hand']['hidden']] == ['friend2']
        assert after_state['settings']['starting_score'] == 0


def test_names_at_create_join_and_rename_keep_identity_scores_and_host(client, manager):
    created = client.post('/api/rooms', json={'player_id': 'host', 'display_name': '  小明  ', 'starting_score': 2500})
    assert created.status_code == 201
    room_id = created.json()['id']
    assert created.json()['seats'][0]['display_name'] == '小明'
    joined = client.post(f'/api/rooms/{room_id}/join', json={'player_id': 'friend1', 'display_name': '朋友甲'})
    assert joined.json()['room']['seats'][1]['display_name'] == '朋友甲'
    manager.join_room(room_id, 'friend2')
    manager.join_room(room_id, 'friend3')
    for pid in ('friend1', 'friend2', 'friend3'):
        manager.set_preparation_ready(room_id, pid, True)
    gs = manager.start_game(room_id, 'host')
    room = manager.get_room(room_id)
    balances = dict(room.cumulative_scores)
    with client.websocket_connect(f'/ws/{room_id}/host') as socket:
        state = receive_type(socket, 'game_state')['state']
        assert next(p for p in state['players'] if p['id'] == 'host')['display_name'] == '小明'
        response = client.patch(f'/api/rooms/{room_id}/players/name', json={'player_id': 'host', 'display_name': '阿明'})
        assert response.status_code == 200
        updated = receive_type(socket, 'game_state')['state']
        assert next(p for p in updated['players'] if p['id'] == 'host')['display_name'] == '阿明'
        assert room.host_id == 'host' and room.cumulative_scores == balances
        assert gs.players[room.seats.index('host')].id == 'host'
    assert next(p for p in client.get(f'/api/rooms/{room_id}/results').json()['players'] if p['player_id'] == 'host')['display_name'] == '阿明'
    again = client.post(f'/api/rooms/{room_id}/join', json={'player_id': 'host', 'display_name': '小明回来了'})
    assert next(p for p in again.json()['room']['seats'] if p['player_id'] == 'host')['display_name'] == '小明回来了'
    assert room.human_players.count('host') == 1


@pytest.mark.parametrize('name', ['', '   ', '名' * 17, 123, None,
                                 '小\x00明', '小\n明', '小\r明', '小\t明', '小\x7f明', '小\x85明'])
def test_invalid_player_names_are_rejected(client, manager, name):
    room = table(manager)
    assert client.patch(f'/api/rooms/{room.id}/players/name', json={'player_id': 'host', 'display_name': name}).status_code in (400, 422)
    assert 'host' not in room.player_names
    if name is not None:  # null means an omitted optional name at room creation/join.
        assert client.post('/api/rooms', json={'player_id': 'host', 'display_name': name}).status_code in (400, 422)
        assert client.post(f'/api/rooms/{room.id}/join', json={'player_id': 'host', 'display_name': name}).status_code in (400, 422)


def test_nickname_length_counts_unicode_code_points_after_trimming(client):
    name = '🀄' * 16
    response = client.post('/api/rooms', json={'player_id': 'host', 'display_name': f'  {name}  '})
    assert response.status_code == 201
    assert response.json()['seats'][0]['display_name'] == name
    assert client.post('/api/rooms', json={'player_id': 'host', 'display_name': name + '🀄'}).status_code == 400


def test_unknown_player_cannot_set_room_name(client, manager):
    room = table(manager, bots=True)
    for player_id in ('outsider', 'ai_player_1'):
        assert client.patch(f'/api/rooms/{room.id}/players/name', json={'player_id': player_id, 'display_name': '新名字'}).status_code == 403
    assert room.player_names == {}


@pytest.mark.asyncio
async def test_name_snapshot_and_stable_bot_names_survive_shuffle(manager, monkeypatch):
    monkeypatch.setattr(room_module.random, 'choice', random.Random(7).choice)
    room = table(manager, bots=True)
    manager.update_player_name(room.id, 'host', '旧昵称')
    room.dealer_advances = 15
    room.dealer_idx = 3
    gs = manager.start_game(room.id, 'host')
    gs.winner = 'host'
    gs.phase = 'ended'
    await ws_api._handle_game_over(room.id)
    history = deepcopy(room.hand_results)
    assert history[0]['winner_name'] == next(p for p in history[0]['seats'] if p['player_id'] == 'host')['display_name'] == '旧昵称'
    old_names = {seat['player_id']: seat['display_name'] for seat in room.to_dict()['seats']}
    continue_all(manager, room)
    assert {seat['player_id']: seat['display_name'] for seat in room.to_dict()['seats']} == old_names
    manager.update_player_name(room.id, 'host', '新昵称')
    assert room.hand_results == history
    assert next(p['display_name'] for p in room.results()['players'] if p['player_id'] == 'host') == '新昵称'
