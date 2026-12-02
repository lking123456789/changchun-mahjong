"""A new friend match draws actual seats independently of lobby entry order."""
import asyncio
from contextlib import ExitStack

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
    for name in ('_connections', '_ai_takeover_tasks'):
        monkeypatch.setattr(ws_api, name, {})
    for name in ('_turn_drivers', '_turn_resume_requested', '_claim_window_active'):
        monkeypatch.setattr(ws_api, name, set())
    monkeypatch.setattr(ws_api, 'AI_DELAY_MIN', 0)
    monkeypatch.setattr(ws_api, 'AI_DELAY_MAX', 0)
    return manager


@pytest.fixture
def client(manager):
    app = FastAPI(); app.include_router(routes.router, prefix='/api'); app.include_router(ws_api.router)
    with TestClient(app) as client:
        yield client


def choose_order(monkeypatch, target):
    original_choice = room_module.random.choice
    calls = []
    def choose(options):
        if len(options) == 23 and all(isinstance(option, tuple) and len(option) == 4 for option in options):
            assert tuple(target) in options
            calls.append(list(options))
            return tuple(target)
        return original_choice(options)
    monkeypatch.setattr(room_module.random, 'choice', choose)
    return calls


def receive(socket, kind):
    for _ in range(40):
        message = socket.receive_json()
        if message['type'] == kind: return message
    pytest.fail(f'Missing {kind}')


def test_real_api_and_private_websockets_follow_shuffled_identity(client, manager, monkeypatch):
    target = ['friend2', 'host', 'friend3', 'friend1']
    calls = choose_order(monkeypatch, target)
    created = client.post('/api/rooms', json={'player_id':'host','display_name':'房主甲','starting_score':1234,'circles':8}).json()
    rid = created['id']
    for i in range(1, 4):
        assert client.post(f'/api/rooms/{rid}/join', json={'player_id':f'friend{i}','display_name':f'好友{i}'}).status_code == 200
        assert client.patch(f'/api/rooms/{rid}/ready', json={'player_id':f'friend{i}','ready':True}).status_code == 200
    prepared = client.get(f'/api/rooms/{rid}').json()
    assert [seat['player_id'] for seat in prepared['seats']] == ['host','friend1','friend2','friend3']
    assert client.post(f'/api/rooms/{rid}/start', json={'player_id':'friend2'}).status_code == 403
    started = client.post(f'/api/rooms/{rid}/start', json={'player_id':'host'})
    assert started.status_code == 200
    assert [player['id'] for player in started.json()['players']] == target
    room = manager.get_room(rid); gs = room.game_state
    assert room.host_id == 'host' and room.dealer_idx == gs.dealer_idx == 0
    assert gs.players[0].id == 'friend2' and [len(player.hand) for player in gs.players] == [14,13,13,13]
    assert room.cumulative_scores == dict.fromkeys(target, 1234)
    with ExitStack() as stack:
        sockets = {pid:stack.enter_context(client.websocket_connect(f'/ws/{rid}/{pid}')) for pid in target}
        for pid, socket in sockets.items():
            state = receive(socket, 'game_state')['state']
            assert [player['id'] for player in state['players']] == target
            assert [player['id'] for player in state['players'] if not player['hand']['hidden']] == [pid]
            assert next(player for player in state['players'] if player['id']=='host')['display_name'] == '房主甲'
            assert state['cumulative_scores'] == dict.fromkeys(target, 1234)
        action = receive(sockets['friend2'], 'action_required')
        assert action['player_idx'] == 0 and 'discard' in action['actions']
        before = list(gs.players[1].hand)
        sockets['host'].send_json({'type':'discard','tile':before[0]})
        assert receive(sockets['host'], 'error')
        assert gs.players[1].hand == before
    assert len(calls) == 1


@pytest.mark.parametrize('dealer_id', ['host','friend1','friend2','friend3'])
def test_each_player_can_be_initial_dealer_without_forcing_host(manager, monkeypatch, dealer_id):
    original = ['host','friend1','friend2','friend3']
    target = [dealer_id] + [pid for pid in original if pid != dealer_id]
    if target == original: target[-2:] = target[-2:][::-1]
    choose_order(monkeypatch, target)
    room = manager.create_room(player_id='host')
    for pid in original[1:]:
        manager.join_room(room.id, pid)
        manager.set_preparation_ready(room.id, pid, True)
    gs = manager.start_game(room.id, 'host')
    assert gs.players[gs.dealer_idx].id == dealer_id
    assert room.seats == target and room.host_id == 'host'


def test_next_ordinary_hand_keeps_randomized_seats_and_balances(manager, monkeypatch):
    target = ['friend2','host','friend3','friend1']
    calls = choose_order(monkeypatch, target)
    room = manager.create_room(player_id='host', circles=8)
    for pid in ['friend1','friend2','friend3']:
        manager.join_room(room.id, pid)
        manager.set_preparation_ready(room.id, pid, True)
    manager.start_game(room.id, 'host')
    room.cumulative_scores['host'] = 1015; room.cumulative_scores['friend2'] = 985
    room.game_state.phase = room.status = 'ended'
    room.dealer_idx = 1
    for pid in room.next_round_required_ids:
        manager.ready_next_round(room.id, pid, 1)
    assert room.seats == target and room.game_state.dealer_idx == 1
    assert room.cumulative_scores['host'] == 1015 and len(calls) == 1


def test_api_start_with_random_bot_dealer_drives_that_bot(client, manager, monkeypatch):
    choose_order(monkeypatch, ['ai_player_1','host','ai_player_3','ai_player_2'])
    rid = client.post('/api/rooms', json={'player_id':'host'}).json()['id']
    for seat in range(1, 4): client.post(f'/api/rooms/{rid}/bots', json={'player_id':'host','seat_index':seat})
    assert client.post(f'/api/rooms/{rid}/start', json={'player_id':'host'}).status_code == 200
    gs = manager.get_room(rid).game_state
    assert gs.dealer_idx == 0 and gs.players[0].id == 'ai_player_1' and gs.players[0].is_ai
    def took_turn():
        # A dealer may legitimately lay eggs or kong before discarding, and its
        # supplement may wait on human claims. Each proves the real driver ran.
        return bool(gs.discards[0] or gs.players[0].eggs or gs.players[0].melds
                    or gs._pending_extension or gs.phase == 'ended')
    async def wait_for_bot():
        for _ in range(100):
            if took_turn(): return
            await asyncio.sleep(.01)
        raise AssertionError('Randomly seated bot dealer never took its turn')
    client.portal.call(wait_for_bot)
    assert took_turn()


def test_legacy_unmanaged_autofill_keeps_compatibility(manager):
    room = manager.create_room()
    gs = manager.start_game(room.id)
    assert [player.id for player in gs.players] == ['ai_player_0','ai_player_1','ai_player_2','ai_player_3']
