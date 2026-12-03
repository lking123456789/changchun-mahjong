"""Regression checks for Changchun actions and multiplayer settlement."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api import websocket as api
from game.game_state import GameState
from game.room_manager import Room, INITIAL_CHIPS


class Socket:
    def __init__(self):
        self.messages = []

    async def send_json(self, payload):
        self.messages.append(payload)


@pytest.fixture
def table(monkeypatch):
    gs = GameState('cc-test', ['a', 'b', 'c', 'd'])
    room = Room('cc-test', 'test', human_players=['a', 'b', 'c', 'd'], game_state=gs, status='playing')
    room.cumulative_scores = {pid: INITIAL_CHIPS for pid in ['a', 'b', 'c', 'd']}
    sockets = {pid: Socket() for pid in ['a', 'b', 'c', 'd']}
    manager = SimpleNamespace(get_room=lambda rid: room if rid == room.id else None, get_rooms=lambda: [room])
    monkeypatch.setattr(api, 'room_manager', manager)
    monkeypatch.setattr(api, '_connections', {room.id: sockets})
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, 'AI_DELAY_MIN', 0)
    monkeypatch.setattr(api, 'AI_DELAY_MAX', 0)
    return gs, room, sockets


@pytest.mark.asyncio
@pytest.mark.parametrize('winner,discarder,ready,expected', [
    (1, 2, True, [-2, 5, -2, -1]),
    (1, 2, False, [0, 5, -5, 0]),
    (1, 0, False, [-6, 6, 0, 0]),
    (0, 1, False, [8, -8, 0, 0]),
])
async def test_direct_multiplier_and_settlement_once(table, winner, discarder, ready, expected):
    gs, room, sockets = table
    gs.phase = 'ended'
    gs.winner = gs.players[winner].id
    gs.win_ron = True
    gs.win_discarder_idx = discarder
    gs.players[discarder].declared_ready = ready
    gs.players[discarder].hand = winning_hand()[:-1] if ready else []
    gs.han_total = 8
    gs.kong_chip_transfers = {'a': 3, 'b': -1, 'c': -1, 'd': -1}
    await api._handle_game_over(room.id)
    first = dict(room.cumulative_scores)
    await api._handle_game_over(room.id)
    assert first == room.cumulative_scores
    assert list(first.values()) == [INITIAL_CHIPS + value*8 + side for value, side in zip(expected, [3,-1,-1,-1])]
    assert sum(room.last_chip_changes.values()) == 0
    assert sum(m['type'] == 'game_over' for m in sockets['a'].messages) == 1


@pytest.mark.asyncio
async def test_side_payments_survive_draw_and_live_display(table):
    gs, room, sockets = table
    gs.kong_chip_transfers = {'a': -3, 'b': 1, 'c': 1, 'd': 1}
    await api._broadcast_game_state(room.id)
    assert sockets['a'].messages[-1]['state']['cumulative_scores']['a'] == INITIAL_CHIPS - 3
    assert room.cumulative_scores['a'] == INITIAL_CHIPS
    gs.phase = 'ended'
    await api._handle_game_over(room.id)
    assert room.cumulative_scores['a'] == INITIAL_CHIPS - 3
    await api._broadcast_game_state(room.id)
    assert sockets['a'].messages[-1]['state']['cumulative_scores']['a'] == INITIAL_CHIPS - 3


@pytest.mark.asyncio
async def test_skipped_player_gets_egg_choice_before_auto_draw(table):
    gs, room, sockets = table
    gs.players[0].hand = ['EAST','SOUTH','WEST']
    gs.players[0].egg_opportunity.skipped_by_pung()
    before = len(gs.wall)
    await api._run_ai_turn(room.id)
    assert len(gs.wall) == before
    assert 'lay_egg' in sockets['a'].messages[-1]['actions']
    assert 'finish_eggs' in sockets['a'].messages[-1]['actions']
    assert sockets['a'].messages[-1]['egg_options']


@pytest.mark.asyncio
async def test_tail_draws_advance_humans_without_discard_prompt(table):
    gs, room, sockets = table
    for player in gs.players:
        player.hand = [f'BAMBOO_{i}' for i in range(1,10)] + [f'CIRCLES_{i}' for i in range(2,6)]
        player.egg_opportunity.finish()
    gs.wall = ['RED'] * 14
    await api._run_ai_turn(room.id)
    assert gs.phase == 'ended'
    assert len(gs.wall) == 12
    assert len(gs.players[0].hand) == 14
    assert len(gs.players[1].hand) == 14
    assert not any(m['type'] == 'action_required' for m in sockets['a'].messages)


def winning_hand():
    return ['BAMBOO_1']*3 + ['CIRCLES_1','CIRCLES_2','CIRCLES_3'] + ['CHARACTERS_1','CHARACTERS_2','CHARACTERS_3','CHARACTERS_4','CHARACTERS_5','CHARACTERS_6'] + ['EAST']*2


@pytest.mark.asyncio
async def test_ready_message_uses_connection_player_before_draw(table, monkeypatch):
    gs, room, sockets = table
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    gs.phase = 'drawing'
    gs.players[0].hand = winning_hand()[:-1]
    gs.wall[-1] = 'WHITE'
    hand = list(gs.players[0].hand)
    await api._handle_message(room.id, 'b', sockets['b'], {'type':'ready','player_idx':0})
    assert sockets['b'].messages[-1]['type'] == 'error'
    assert not gs.players[0].declared_ready
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'ready','tile':'EAST'})
    assert sockets['a'].messages[-1]['type'] == 'error'
    assert not gs.players[0].declared_ready
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'ready'})
    assert gs.players[0].declared_ready
    assert gs.players[0].hand == hand
    assert gs.discards[0] == []
    assert gs.phase == 'drawing'
    assert gs.treasure.tile == 'WHITE'
    assert sockets['b'].messages[-1]['state']['treasure']['active_tile'] is None
    assert sockets['a'].messages[-1]['state']['treasure']['active_tile'] == 'WHITE'


@pytest.mark.asyncio
async def test_lay_egg_and_finish_messages(table, monkeypatch):
    gs, room, sockets = table
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    gs.phase = 'discarding'
    gs.players[0].egg_opportunity.drawn()
    gs.players[0].hand = ['EAST','SOUTH','WEST','RED']
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'lay_egg','kind':'wind','tiles':['EAST','SOUTH','WEST']})
    assert gs.players[0].eggs == [{'kind':'wind','tiles':['EAST','SOUTH','WEST']}]
    assert gs.players[0].hand == ['RED']
    assert gs.kong_chip_transfers['a'] == 3
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'finish_eggs'})
    assert gs.players[0].egg_opportunity.closed


@pytest.mark.asyncio
async def test_two_winners_keep_nearest_seat_priority(table, monkeypatch):
    gs, room, sockets = table
    monkeypatch.setattr(api, 'CLAIM_TIMEOUT', 1)
    gs.last_discard = 'EAST'
    gs.last_discard_player = 0
    gs.discards[0] = ['EAST']
    for idx in (1,2):
        gs.players[idx].hand = winning_hand()[:-1]
    gs.players[3].hand = []
    gs._open_claim_window()
    task = asyncio.create_task(api._handle_claim_window(room.id))
    await asyncio.sleep(0)
    await api._handle_message(room.id, 'c', sockets['c'], {'type':'win'})
    assert gs.phase == 'claiming'
    await api._handle_message(room.id, 'b', sockets['b'], {'type':'win'})
    await task
    assert gs.winner == 'b'
    assert room.status == 'ended'


@pytest.mark.asyncio
async def test_duplicate_turn_drivers_do_not_double_draw(table, monkeypatch):
    entered = asyncio.Event()
    release = asyncio.Event()
    calls = []
    async def drive(room_id):
        calls.append(room_id)
        entered.set()
        await release.wait()
    monkeypatch.setattr(api, '_drive_turns', drive)
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    first = asyncio.create_task(api._run_ai_turn('cc-test'))
    await entered.wait()
    await api._run_ai_turn('cc-test')
    release.set()
    await first
    assert calls == ['cc-test']
    assert not api._turn_drivers


def test_http_and_real_websocket_ready_flow(monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    from api.routes import room_manager
    monkeypatch.setattr(api, 'room_manager', room_manager)
    monkeypatch.setattr(api, '_connections', {})
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    with TestClient(app) as client:
        response = client.post('/api/rooms', json={'name':'长春联机测试'})
        assert response.status_code == 201
        room_id = response.json()['id']
        try:
            for name in ['a','b','c','d']:
                assert client.post(f'/api/rooms/{room_id}/join', json={'player_id':name}).status_code == 200
            for name in ['b','c','d']:
                assert client.patch(f'/api/rooms/{room_id}/ready', json={'player_id':name,'ready':True}).status_code == 200
            room_manager.start_game(room_id)
            room = room_manager.get_room(room_id)
            gs = room.game_state
            gs.players[0].hand = winning_hand()[:-1]
            gs.phase = 'drawing'
            gs.last_drawn_tile = None
            gs.wall[-1] = 'WHITE'  # Do not immediately tong-bao on this waiting hand.
            for player in gs.players[1:]:
                player.hand = []
            assert client.get('/game.html').status_code == 200
            with client.websocket_connect(f'/ws/{room_id}/a') as first:
                initial = first.receive_json()
                assert initial['type'] == 'game_state'
                assert 'ready' in initial['state']['available_actions']
                first.send_json({'type':'ready'})
                for _ in range(20):
                    message = first.receive_json()
                    if message['type'] == 'game_state' and message['state']['players'][0]['declared_ready']:
                        assert message['state']['treasure']['active_tile'] is not None
                        break
                else:
                    raise AssertionError('Ready declaration was not broadcast')
                with client.websocket_connect(f'/ws/{room_id}/b') as second:
                    state = second.receive_json()['state']
                    assert state['treasure']['active_tile'] is None
                    assert state['players'][0]['hand']['hidden'] is True
        finally:
            room_manager._rooms.pop(room_id, None)


@pytest.mark.asyncio
@pytest.mark.parametrize('seed', range(5))
async def test_full_ai_games_reach_settlement_without_stalling(table, seed):
    import random
    gs, room, sockets = table
    random.seed(seed)
    from game.tiles import build_deck, is_flower_tile
    gs.wall = [tile for tile in build_deck() if not is_flower_tile(tile)]
    random.shuffle(gs.wall)
    gs.deal_initial_tiles()
    for player in gs.players:
        player.is_ai = True
    await api._run_ai_turn(room.id)
    async def settled():
        while room.status != 'ended':
            await asyncio.sleep(0.01)
    await asyncio.wait_for(settled(), timeout=15)
    assert gs.phase == 'ended'
    assert sum(room.last_chip_changes.values()) == 0
    assert sum(room.cumulative_scores.values()) == INITIAL_CHIPS * 4
    assert gs.remaining_tiles() >= 12
    assert not api._claim_window_active


@pytest.mark.asyncio
@pytest.mark.parametrize('index', [False, '0', None, [], {}, -1, 99])
async def test_malformed_supplement_indices_are_rejected_without_mutation(table, monkeypatch, index):
    gs, room, sockets = table
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    gs.phase = 'discarding'
    gs.players[0].hand = ['EAST']
    gs.players[0].eggs = [{'kind':'wind','tiles':['SOUTH','WEST','NORTH']}]
    gs.last_drawn_tile = 'EAST'
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'supplement_egg','egg_index':index})
    assert sockets['a'].messages[-1]['type'] == 'error'
    assert gs.players[0].hand == ['EAST']
    assert gs.phase == 'discarding'
    assert not gs.kong_chip_transfers



@pytest.mark.asyncio
async def test_action_during_prompt_send_resumes_after_driver_exits(table, monkeypatch):
    gs, room, sockets = table
    gs.players[0].hand = ['EAST','SOUTH','WEST']
    gs.players[0].egg_opportunity.skipped_by_pung()
    before = len(gs.wall)
    prompt_started = asyncio.Event()
    release_prompt = asyncio.Event()
    real_prompt = api._send_action_required

    async def blocked_prompt(room_id, idx):
        prompt_started.set()
        await release_prompt.wait()
        await real_prompt(room_id, idx)

    monkeypatch.setattr(api, '_send_action_required', blocked_prompt)
    driver = asyncio.create_task(api._run_ai_turn(room.id))
    await prompt_started.wait()
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'finish_eggs'})
    await asyncio.sleep(0)
    assert room.id in api._turn_resume_requested
    release_prompt.set()
    await driver
    async def drew():
        while len(gs.wall) == before:
            await asyncio.sleep(0)
    await asyncio.wait_for(drew(), 1)
    assert len(gs.wall) == before - 1
    assert gs.phase == 'discarding'



def test_ai_seat_takeover_keeps_earned_egg_payments(table):
    gs, room, sockets = table
    gs.players[1].id = 'ai_player_1'
    gs.players[1].is_ai = True
    room.cumulative_scores.pop('b')
    room.cumulative_scores['ai_player_1'] = 1020
    gs.kong_chip_transfers = {'ai_player_1': 6, 'a': -2, 'c': -2, 'd': -2}
    room.last_chip_changes = {'ai_player_1': 20}
    api._transfer_ai_seat(room, 1, 'new-human')
    assert gs.players[1].id == 'new-human'
    assert not gs.players[1].is_ai
    assert api._display_scores(room)['new-human'] == 1026
    assert gs.kong_chip_transfers['new-human'] == 6
    assert 'ai_player_1' not in gs.kong_chip_transfers
    assert 'ai_player_1' not in room.cumulative_scores



@pytest.mark.asyncio
@pytest.mark.parametrize('declared,actual_wait,expected', [
    (False, True, [0, 5, -5, 0]),
    (True, False, [-2, 5, -2, -1]),
])
async def test_discard_liability_uses_explicit_ready_declaration(table, declared, actual_wait, expected):
    gs, room, sockets = table
    gs.phase = 'ended'
    gs.winner = 'b'
    gs.win_ron = True
    gs.win_discarder_idx = 2
    gs.han_total = 1
    gs.players[2].declared_ready = declared
    gs.players[2].hand = winning_hand()[:-1] if actual_wait else []
    await api._handle_game_over(room.id)
    assert [room.last_chip_changes[pid] for pid in ['a','b','c','d']] == expected

@pytest.mark.asyncio
async def test_claim_prompt_reports_actual_remaining_time_and_generation(table, monkeypatch):
    gs, room, sockets = table
    gs.last_discard = 'RED'
    gs.last_discard_player = 0
    gs.players[1].hand = ['RED', 'RED']
    gs._open_claim_window()
    generation = gs.claim_generation
    monkeypatch.setattr(api, 'monotonic', lambda: gs.claim_opened_at + 7.5)
    await api._send_claim_window(room.id, 'RED')
    message = sockets['b'].messages[-1]
    assert message['timeout'] == 22.5
    assert message['claim_generation'] == generation
    assert message['claim_type'] == 'normal'
    gs._open_claim_window()
    assert gs.claim_generation == generation + 1


@pytest.mark.asyncio
async def test_stale_claim_prompt_cannot_apply_to_new_window(table):
    gs, room, sockets = table
    gs.last_discard = 'RED'
    gs.last_discard_player = 0
    gs.players[1].hand = ['RED', 'RED']
    gs._open_claim_window()
    old = gs.claim_generation
    gs._open_claim_window()
    await api._handle_message(room.id, 'b', sockets['b'], {'type':'pung', 'claim_generation':old})
    assert sockets['b'].messages[-1]['type'] == 'error'
    assert gs.players[1].hand == ['RED', 'RED']
    assert not gs._skipped_claims


@pytest.mark.asyncio
async def test_human_ready_choice_stops_automatic_draw(table):
    gs, room, sockets = table
    gs.players[0].hand = winning_hand()[:-1]
    before = list(gs.wall)
    await api._run_ai_turn(room.id)
    assert gs.phase == 'drawing'
    assert gs.wall == before
    prompt = sockets['a'].messages[-1]
    assert prompt['type'] == 'action_required'
    assert prompt['actions'] == ['ready','draw']
    assert prompt['ready_available']
    assert prompt['ready_discards'] == []


@pytest.mark.asyncio
async def test_draw_message_declines_ready_without_changing_turn(table, monkeypatch):
    gs, room, sockets = table
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    gs.players[0].hand = winning_hand()[:-1]
    gs.wall[0] = 'WHITE'
    before = len(gs.wall)
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'draw'})
    assert gs.phase == 'discarding' and gs.current_turn == 0
    assert len(gs.wall) == before - 1
    assert not gs.players[0].declared_ready
    assert gs.treasure.tile is None
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'draw'})
    assert sockets['a'].messages[-1]['type'] == 'error'
    assert len(gs.wall) == before - 1


@pytest.mark.asyncio
async def test_ready_nonwin_then_driver_draws_once(table, monkeypatch):
    gs, room, sockets = table
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    gs.players[0].hand = winning_hand()[:-1]
    gs.wall[-1] = 'WHITE'
    gs.wall[0] = 'CIRCLES_9'
    before = len(gs.wall)
    await api._handle_message(room.id, 'a', sockets['a'], {'type':'ready'})
    assert gs.phase == 'drawing' and len(gs.players[0].hand) == 13
    assert len(gs.wall) == before - 1
    await api._run_ai_turn(room.id)
    assert gs.phase == 'discarding' and gs.current_turn == 0
    assert len(gs.players[0].hand) == 14
    assert len(gs.wall) == before - 2
    assert gs.last_drawn_tile == 'CIRCLES_9'

@pytest.mark.asyncio
async def test_room_broadcast_survives_concurrent_new_connection(table):
    gs, room, sockets = table
    class JoiningSocket:
        async def send_json(self, payload):
            api._connections['joined_during_broadcast'] = {}
    api._connections[room.id] = {'a': JoiningSocket()}
    await api._broadcast_room_update()
    assert 'joined_during_broadcast' in api._connections

@pytest.mark.asyncio
@pytest.mark.parametrize('win_type,multiplier', [('摸宝胡',32),('通宝胡',64),('自摸',32)])
@pytest.mark.parametrize('winner_is_dealer', [False,True])
async def test_bao_includes_self_draw_factor(table, win_type, multiplier, winner_is_dealer):
    gs, room, sockets = table
    gs.dealer_idx = 0 if winner_is_dealer else 2
    gs.phase = 'ended'
    gs.winner = 'a'
    gs.win_ron = False
    gs.win_type = win_type
    gs.han_total = multiplier
    await api._handle_game_over(room.id)
    factor = 2 if win_type == '自摸' else 1
    shares = [0,2,2,2] if winner_is_dealer else [0,1,2,1]
    expected = [-share*multiplier*factor for share in shares]
    expected[0] = -sum(expected)
    assert list(room.last_chip_changes.values()) == expected
    result = next(m for m in sockets['a'].messages if m['type']=='game_over')
    ledger = result['settlement']
    assert ledger['self_draw_included'] is (win_type != '自摸')
    assert [row['base_share'] for row in ledger['rows']] == [n*factor for n in shares]
    assert sum(room.last_chip_changes.values()) == 0
    before = dict(room.cumulative_scores)
    await api._handle_game_over(room.id)
    assert room.cumulative_scores == before


@pytest.mark.asyncio
async def test_mobao_screenshot_128_plus_5_egg_points(table):
    gs, room, sockets = table
    gs.dealer_idx = 2
    gs.phase = 'ended'
    gs.winner = 'a'
    gs.win_ron = False
    gs.win_type = '摸宝胡'
    gs.han_total = 32
    gs._pay_all(0,1,'下蛋')
    gs._pay_all(0,1,'下蛋')
    gs._pay_all(1,1,'下蛋')
    await api._handle_game_over(room.id)
    assert list(room.last_chip_changes.values()) == [133,-31,-67,-35]
    result = next(m for m in sockets['a'].messages if m['type']=='game_over')
    assert [r['hu_net'] for r in result['settlement']['rows']] == [128,-32,-64,-32]
    assert [r['egg_net'] for r in result['settlement']['rows']] == [5,1,-3,-3]
