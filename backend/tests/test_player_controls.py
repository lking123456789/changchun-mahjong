"""Stable-ID operation preferences and explicit AI delegation."""
import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest

from api import websocket as api
from game.game_state import GameState
from game.room_manager import Room, RoomManager


DEFAULTS = dict.fromkeys(('skip_chow', 'skip_pung', 'skip_kong', 'auto_play'), False)


class Socket:
    def __init__(self):
        self.messages = []

    async def send_json(self, message):
        self.messages.append(message)


@pytest.fixture
def table(monkeypatch):
    game = GameState('controls', list('abcd'))
    game.phase = 'discarding'; game.current_turn = 0
    game.players[0].hand = ['BAMBOO_3'] * 3 + ['BAMBOO_2', 'BAMBOO_4', 'CIRCLES_2']
    game.last_drawn_tile = 'CIRCLES_2'
    room = Room(game.room_id, '偏好测试', human_players=list('abcd'), seats=list('abcd'),
                host_id='a', managed=True, game_state=game, status='playing', round_number=1, circles=8)
    room.cumulative_scores = dict.fromkeys('abcd', 1000)
    sockets = {pid: Socket() for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: room, get_rooms=lambda: [room]))
    monkeypatch.setattr(api, '_connections', {room.id: sockets})
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, '_ai_takeover_tasks', {})
    monkeypatch.setattr(api, 'AI_DELAY_MIN', 0)
    monkeypatch.setattr(api, 'AI_DELAY_MAX', 0)
    return game, room, sockets


def claim(game, tile='BAMBOO_3'):
    game.current_turn = 3; game.last_discard_player = 3; game.last_discard = tile
    game.discards[3].append(tile)
    game._open_claim_window()


@pytest.mark.parametrize('patch', [{}, {'skip_chow': 1}, {'skip_pung': 'true'}, {'skip_kong': None},
    {'auto_play': []}, {'auto_play': True, 'skip_chow': 0}, {'player_id': 'b'}, {'unknown': False}])
def test_invalid_patch_cannot_partially_mutate(table, patch):
    game, room, _ = table
    with pytest.raises(ValueError):
        room.set_player_controls('a', patch)
    assert room.controls_for('a') == DEFAULTS and game.players[0].controls() == DEFAULTS


@pytest.mark.parametrize('player_id', ['outsider', 'ai_player_1'])
def test_only_seated_human_can_change_controls(table, player_id):
    _, room, _ = table
    with pytest.raises(PermissionError):
        room.set_player_controls(player_id, {'auto_play': True})
    assert not room.player_controls


def test_partial_patch_and_private_snapshot(table):
    game, room, _ = table
    room.set_player_controls('a', {'skip_chow': True, 'auto_play': True})
    room.set_player_controls('a', {'skip_kong': True})
    expected = {**DEFAULTS, 'skip_chow': True, 'skip_kong': True, 'auto_play': True}
    assert room.controls_for('a') == expected
    assert game.to_dict(0)['self_controls'] == expected
    assert game.to_dict(1)['self_controls'] == DEFAULTS and game.to_dict()['self_controls'] is None
    assert game.to_dict(1)['players'][0]['auto_play'] is True
    assert game.to_dict(1)['players'][0]['hand']['hidden']
    assert not game.to_dict(0)['players'][0]['hand']['hidden']
    assert game.to_dict(0)['available_actions'] == []
    assert 'discard' in game.get_available_actions(0)  # Internal AI legality remains usable.
    copied = room.controls_for('a'); copied['auto_play'] = False
    assert room.controls_for('a')['auto_play'] is True


def test_controls_follow_id_across_hands_and_shuffle_but_new_match_defaults_off():
    manager = RoomManager(); room = manager.create_room('控制', 'a', circles=8)
    for pid in 'bcd':
        manager.join_room(room.id, pid); manager.set_preparation_ready(room.id, pid, True)
    room.set_player_controls('a', {'skip_pung': True, 'auto_play': True})
    first = manager.start_game(room.id, 'a')
    assert next(player for player in first.players if player.id == 'a').auto_play
    room.status = 'ended'; first.phase = 'ended'
    room.next_round_ready_ids.update('abcd')
    room.next_seats = room.seats[1:] + room.seats[:1]
    following = manager.start_game(room.id, 'a')
    player = next(player for player in following.players if player.id == 'a')
    assert player.auto_play and player.skip_pung
    room.status = 'ended'; following.phase = 'ended'; room.dealer_advances = 32
    fresh = manager.rematch_room(room.id, 'a')
    assert fresh.controls_for('a') == DEFAULTS


@pytest.mark.parametrize('flag,action', [('skip_chow', 'chow'), ('skip_pung', 'pung'), ('skip_kong', 'kong')])
def test_preference_filters_and_rejects_matching_claim(table, flag, action):
    game, room, _ = table; claim(game)
    assert {'chow', 'pung', 'kong'} <= set(game.get_available_actions(0))
    room.set_player_controls('a', {flag: True})
    assert action not in game.get_available_actions(0)
    with pytest.raises(ValueError):
        {'chow': lambda: game.claim_chow(0, ['BAMBOO_2', 'BAMBOO_4']),
         'pung': lambda: game.claim_pung(0), 'kong': lambda: game.claim_kong(0, 'BAMBOO_3')}[action]()
    assert not game._skipped_claims


def test_skip_kong_also_blocks_concealed_and_added_kong(table):
    game, room, _ = table; room.set_player_controls('a', {'skip_kong': True})
    for hand, melds in [(['RED'] * 4, []), (['RED'], [['RED'] * 3])]:
        game.players[0].hand = hand; game.players[0].melds = melds
        assert not game.kong_options(0) and 'kong' not in game.get_available_actions(0)
        with pytest.raises(ValueError): game.claim_kong(0, 'RED')
        assert game.players[0].hand == hand and not game.kong_chip_transfers


@pytest.mark.parametrize('patch,expected', [({}, 'kong'), ({'skip_kong': True}, 'pung'),
    ({'skip_kong': True, 'skip_pung': True}, 'chow'),
    ({'skip_kong': True, 'skip_pung': True, 'skip_chow': True}, None)])
def test_active_proxy_respects_all_response_preferences(table, monkeypatch, patch, expected):
    game, room, _ = table; claim(game)
    room.set_player_controls('a', {'auto_play': True, **patch})
    monkeypatch.setattr(api._ai, 'decide_claim', lambda *args: True)
    before_wall = len(game.wall)
    api._resolve_automatic_claim(game, 0)
    if expected is None:
        assert 0 in game._skipped_claims and game._best_claim is None
        assert game.phase == 'claiming' and not game.players[0].melds
    else:
        assert game.phase == 'discarding' and game.current_turn == 0
        expected_tiles = {'kong': ['BAMBOO_3'] * 4, 'pung': ['BAMBOO_3'] * 3,
                          'chow': ['BAMBOO_2', 'BAMBOO_3', 'BAMBOO_4']}[expected]
        assert game.players[0].melds == [expected_tiles]
        assert len(game.wall) == before_wall - (expected == 'kong')
        assert game.kong_chip_transfers == ({'a':3,'b':-1,'c':-1,'d':-1} if expected == 'kong' else {})
    after = deepcopy(game.to_dict(0))
    generation = game.claim_generation
    api._resolve_automatic_claim(game, 0)
    assert game.claim_generation == generation
    assert game.to_dict(0) == after


@pytest.mark.asyncio
async def test_midwindow_switch_autopasses_without_resetting_deadline(table, monkeypatch):
    game, room, sockets = table; claim(game)
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    before = game.claim_generation, game.claim_opened_at
    await api._handle_message(room.id, 'a', sockets['a'], {'type': 'set_player_controls', 'skip_chow': True, 'skip_pung': True, 'skip_kong': True})
    assert 0 in game._skipped_claims and (game.claim_generation, game.claim_opened_at) == before
    ack = next(message for message in sockets['a'].messages if message['type'] == 'player_controls')
    assert ack['controls'] == {**DEFAULTS, 'skip_chow': True, 'skip_pung': True, 'skip_kong': True}
    assert not any(message['type'] == 'player_controls' for message in sockets['b'].messages)


def winning_wait():
    return ['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4'] + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7'] + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9', 'RED']


@pytest.mark.asyncio
async def test_all_skip_preferences_never_skip_a_possible_win(table, monkeypatch):
    game, room, sockets = table; game.players[0].hand = winning_wait(); claim(game, 'RED')
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    await api._handle_message(room.id, 'a', sockets['a'], {'type': 'set_player_controls', 'skip_chow': True, 'skip_pung': True, 'skip_kong': True})
    assert 'win' in game.get_available_actions(0) and 0 not in game._skipped_claims


@pytest.mark.asyncio
async def test_explicit_proxy_accepts_pending_bao_but_never_prepares_next_hand(table):
    game, room, _ = table; game.players[0].hand = winning_wait()
    game.phase = 'drawing'; game.wall[-1] = 'RED'; game.declare_ready(0)
    assert game.phase == 'winning' and game.pending_bao_win['require_confirmation']
    room.set_player_controls('a', {'auto_play': True})
    await api._run_ai_turn(room.id)
    assert room.status == 'ended' and game.win_type == '通宝胡'
    assert not room.next_round_ready_ids and not room.preparation_ready_ids
    assert len(room.hand_results) == 1


@pytest.mark.asyncio
async def test_proxy_off_during_driver_delay_prevents_residual_discard(table, monkeypatch):
    game, room, sockets = table; room.set_player_controls('a', {'auto_play': True})
    entered, resume = asyncio.Event(), asyncio.Event()
    async def delayed(_):
        entered.set(); await resume.wait()
    monkeypatch.setattr(api.asyncio, 'sleep', delayed)
    hand = list(game.players[0].hand)
    driver = asyncio.create_task(api._run_ai_turn(room.id))
    await entered.wait()
    room.set_player_controls('a', {'auto_play': False})
    resume.set(); await driver
    assert game.players[0].hand == hand and not game.discards[0]
    assert not game.players[0].is_ai and not game.players[0].auto_play
    assert sockets['a'].messages[-1]['actions'] == ['discard']


@pytest.mark.asyncio
async def test_proxy_off_makes_pending_bao_manual_even_after_takeover(table):
    game, room, _ = table; room.set_player_controls('a', {'auto_play': True})
    game.players[0].hand = winning_wait(); game.phase = 'drawing'; game.wall[-1] = 'RED'; game.declare_ready(0)
    assert not game.pending_bao_win['require_confirmation']
    room.set_player_controls('a', {'auto_play': False})
    game.players[0].is_ai = True
    await api._run_ai_turn(room.id)
    assert game.phase == 'winning' and game.winner is None


@pytest.mark.asyncio
async def test_proxy_blocks_manual_commands_but_can_be_switched_off(table, monkeypatch):
    game, room, sockets = table
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    room.set_player_controls('a', {'auto_play': True})
    hand = list(game.players[0].hand)
    await api._handle_message(room.id, 'a', sockets['a'], {'type': 'discard', 'tile': 'CIRCLES_2'})
    assert game.players[0].hand == hand and sockets['a'].messages[-1]['type'] == 'error'
    await api._handle_message(room.id, 'a', sockets['a'], {'type': 'set_player_controls', 'auto_play': False})
    assert not game.players[0].auto_play
    assert any(message['type'] == 'player_controls' and not message['controls']['auto_play'] for message in sockets['a'].messages)


@pytest.mark.asyncio
async def test_spoofed_or_invalid_ws_patch_leaves_everyone_unchanged(table):
    game, room, sockets = table
    for payload in [{'auto_play': True, 'player_id': 'b'}, {'auto_play': 'true'}, {}]:
        await api._handle_message(room.id, 'a', sockets['a'], {'type': 'set_player_controls', **payload})
        assert sockets['a'].messages[-1]['type'] == 'error'
        assert not room.player_controls and all(player.controls() == DEFAULTS for player in game.players)


def test_reconnect_preserves_explicit_proxy_and_private_hand(table, monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    game, room, _ = table
    room.set_player_controls('a', {'auto_play': True, 'skip_pung': True})
    game.current_turn = 1  # Keep this reconnect test from advancing the hand.
    monkeypatch.setattr(api, '_connections', {})
    with TestClient(app) as client:
        for _ in range(2):
            with client.websocket_connect(f'/ws/{room.id}/a') as ws:
                state = ws.receive_json()['state']
                assert state['self_controls']['auto_play'] and state['self_controls']['skip_pung']
                assert state['players'][0]['hand']['tiles'] == game.players[0].hand
                assert state['players'][1]['hand']['hidden']
                assert state['available_actions'] == []
    assert room.controls_for('a')['auto_play']
