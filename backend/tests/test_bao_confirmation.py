"""Bao wins freeze the round until the actual human clicks win."""
from copy import deepcopy
from types import SimpleNamespace
import pytest

from api import websocket as api
from game.game_state import GameState
from game.room_manager import Room


def waiting_hand():
    return ['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4'] + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7'] + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9'] + ['RED']


def pending_game(kind='tong', ai=False):
    game = GameState('bao-confirm', list('abcd'))
    game.players[0].hand = waiting_hand()
    game.players[0].is_ai = ai
    game.wall = ['CIRCLES_8'] * 40
    if kind == 'tong':
        game.wall[-1] = 'RED'
        game.declare_ready(0)
    else:
        game.players[0].declared_ready = True
        game.treasure.tile = 'CIRCLES_8'
        game.treasure.revealed_tiles = ['CIRCLES_8']
        game.draw_tile(0)
    return game


class Socket:
    def __init__(self):
        self.messages = []

    async def send_json(self, message):
        self.messages.append(message)


def service(monkeypatch, game):
    room = Room(game.room_id, '宝胡确认', human_players=list('abcd'), seats=list('abcd'),
                host_id='a', managed=True, game_state=game, status='playing', round_number=1, circles=8)
    room.cumulative_scores = {pid: 1000 for pid in 'abcd'}
    sockets = {pid: Socket() for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: room, get_rooms=lambda: [room]))
    monkeypatch.setattr(api, '_connections', {room.id: sockets})
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, '_ai_takeover_tasks', {})
    monkeypatch.setattr(api, 'AI_DELAY_MIN', 0)
    monkeypatch.setattr(api, 'AI_DELAY_MAX', 0)
    return room, sockets


@pytest.mark.parametrize('kind,win_type,total,hand_count', [('tong', '通宝胡', 32, 13), ('mo', '摸宝胡', 16, 14)])
def test_bao_has_no_winner_or_payment_until_confirmed(kind, win_type, total, hand_count):
    game = pending_game(kind)
    original_hand, original_wall = list(game.players[0].hand), list(game.wall)
    assert game.phase == 'winning' and game.winner is None
    assert game.win_type is None and game.han_total == 0 and game.scoring_hand is None
    assert game.players[0].score == 0 and not game.kong_chip_transfers
    assert len(original_hand) == hand_count
    assert game.get_available_actions(0) == ['win']
    assert all(not game.get_available_actions(idx) for idx in [1, 2, 3])
    private = game.to_dict(0)['pending_bao_win']
    assert private['win_type'] == win_type and private['han_total'] == total
    assert 'scoring_hand' not in private and 'score' not in private
    for viewer in (1, 2, 3, None):
        public = game.to_dict(viewer)
        assert public['pending_bao_win'] is None and public['treasure']['active_tile'] is None
        assert public['winner'] is None and public['scoring_hand'] is None
    game.declare_win(0)
    assert game.phase == 'ended' and game.winner == 'a' and game.win_type == win_type
    assert game.han_total == total and game.pending_bao_win is None
    assert game.players[0].hand == original_hand and game.wall == original_wall
    with pytest.raises(ValueError):
        game.declare_win(0)


@pytest.mark.parametrize('action', [
    lambda g: g.draw_tile(0), lambda g: g.discard_tile(0, g.last_drawn_tile or 'RED'),
    lambda g: g.declare_ready(0), lambda g: g.finish_eggs(0),
    lambda g: g.lay_egg(0, 'wind', ['EAST', 'SOUTH', 'WEST']),
    lambda g: g.supplement_egg(0, 0, 'BAMBOO_1'), lambda g: g.claim_kong(0, 'BAMBOO_1'),
    lambda g: g.claim_pung(0), lambda g: g.claim_chow(0, ['CIRCLES_2', 'CIRCLES_3']),
    lambda g: g.skip_claim(0), lambda g: g.declare_win(1),
])
def test_every_other_action_is_rejected_without_mutating_pending_win(action):
    game = pending_game('mo')
    state, pending, wall = game.to_dict(0), deepcopy(game.pending_bao_win), list(game.wall)
    with pytest.raises(ValueError):
        action(game)
    assert game.to_dict(0) == state and game.pending_bao_win == pending and game.wall == wall


def test_refreshed_treasure_is_confirmed_on_own_turn_without_normal_draw():
    game = GameState('rerolled-bao', list('abcd'))
    game.players[1].hand = waiting_hand()
    game.players[1].declared_ready = True
    game.wall = ['CIRCLES_8'] * 40 + ['RED']
    game.treasure.tile = 'WHITE'; game.treasure.revealed_tiles = ['WHITE']
    game.discards[2] = ['WHITE'] * 3
    game._refresh_treasure()
    assert game.treasure.tile == 'RED' and game.pending_bao_win is None
    wall = list(game.wall)
    game.current_turn = 1; game.phase = 'drawing'
    assert game.draw_tile(1) is None
    assert game.phase == 'winning' and game.wall == wall and len(game.players[1].hand) == 13
    game.declare_win(1)
    assert game.win_type == '通宝胡' and game.wall == wall


def test_final_tail_mobao_does_not_flow_or_advance_before_confirmation():
    game = GameState('last-bao', list('abcd'))
    game.players[0].declared_ready = True; game.players[0].hand = waiting_hand()
    game.treasure.tile = 'CIRCLES_8'; game.treasure.revealed_tiles = ['CIRCLES_8']
    game.wall = ['CIRCLES_8'] * 12
    game.draw_tile(0)
    assert game.phase == 'winning' and game.remaining_tiles() == 12 and game.current_turn == 0
    game.declare_win(0)
    assert game.winner == 'a' and game.win_type == '摸宝胡'


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['tong', 'mo'])
async def test_human_driver_waits_then_win_message_settles_exactly_once(monkeypatch, kind):
    game = pending_game(kind); room, sockets = service(monkeypatch, game)
    await api._run_ai_turn(room.id)
    assert game.phase == 'winning' and room.cumulative_scores == dict.fromkeys('abcd', 1000)
    assert sockets['a'].messages[-1]['actions'] == ['win']
    assert sockets['a'].messages[-1]['pending_bao_win']['win_type'] in ('通宝胡', '摸宝胡')
    await api._handle_message(room.id, 'b', sockets['b'], {'type': 'win'})
    assert game.phase == 'winning' and sockets['b'].messages[-1]['type'] == 'error'
    await api._handle_message(room.id, 'a', sockets['a'], {'type': 'win'})
    first = dict(room.cumulative_scores)
    assert game.phase == 'ended' and room.status == 'ended' and len(room.hand_results) == 1
    assert first['a'] == 1000 + 6 * game.han_total  # Dealer base only; no second self-draw ×2.
    await api._handle_message(room.id, 'a', sockets['a'], {'type': 'win'})
    await api._handle_game_over(room.id)
    assert room.cumulative_scores == first and len(room.hand_results) == 1


@pytest.mark.asyncio
async def test_ai_confirms_automatically_but_takeover_cannot_accept_existing_human_prompt(monkeypatch):
    game = pending_game(ai=True); room, _ = service(monkeypatch, game)
    await api._run_ai_turn(room.id)
    assert game.phase == room.status == 'ended'
    game = pending_game(); room, _ = service(monkeypatch, game)
    monkeypatch.setattr(api, '_connections', {})
    monkeypatch.setattr(api, 'AI_TAKEOVER_GRACE', 0)
    await api._delayed_ai_takeover(room.id, 'a')
    await api._run_ai_turn(room.id)
    assert game.players[0].is_ai and game.phase == 'winning' and room.status == 'playing'
    assert game.winner is None and not room.hand_results


def test_real_websocket_reconnect_keeps_private_confirmation(monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    game = pending_game(); room, _ = service(monkeypatch, game)
    monkeypatch.setattr(api, '_connections', {})
    with TestClient(app) as client:
        with client.websocket_connect(f'/ws/{room.id}/a') as first:
            state = first.receive_json()['state']
            assert state['phase'] == 'winning' and state['available_actions'] == ['win']
            assert state['pending_bao_win']['win_type'] == '通宝胡'
        with client.websocket_connect(f'/ws/{room.id}/b') as other:
            state = other.receive_json()['state']
            assert state['pending_bao_win'] is None and state['treasure']['active_tile'] is None
            with client.websocket_connect(f'/ws/{room.id}/a') as returned:
                state = returned.receive_json()['state']
                assert state['phase'] == 'winning' and state['available_actions'] == ['win']
                returned.send_json({'type': 'win'})
                for _ in range(12):
                    message = returned.receive_json()
                    if message['type'] == 'game_over':
                        assert message['win_type'] == '通宝胡'
                        break
                else:
                    raise AssertionError('Confirmed win did not settle')
    assert room.status == 'ended' and len(room.hand_results) == 1
