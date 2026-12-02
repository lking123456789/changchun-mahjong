"""Luxury seven pairs and kong choices that preserve a declared-ready hand."""
from collections import Counter
from copy import deepcopy

import pytest

from api import routes, websocket as api
from game.changchun_rules import is_winning_hand, score_hand, waiting_tiles
from game.game_state import GameState
from game.room_manager import Room, RoomManager


LUXURY = (['BAMBOO_8'] * 2 + ['BAMBOO_9'] * 2 + ['CIRCLES_3'] * 2
          + ['CIRCLES_5'] * 2 + ['CIRCLES_9'] * 4 + ['CHARACTERS_3'] * 2)
SAFE_WAIT = (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
             + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
             + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9'] + ['RED'])


def state_for(hand, melds=(), reserved=None, eggs=()):
    gs = GameState('ready-kong', list('abcd'))
    gs.wall.sort()
    gs.players[0].hand = list(hand)
    gs.players[0].melds = deepcopy(list(melds))
    gs.players[0].eggs = deepcopy(list(eggs))
    for tile in hand + [tile for meld in melds for tile in meld] + [tile for egg in eggs for tile in egg['tiles']]:
        gs.wall.remove(tile)
    if reserved:
        gs.wall.remove(reserved)
    for player in gs.players[1:]:
        player.hand = [gs.wall.pop(0) for _ in range(13)]
    if reserved:
        gs.wall.insert(0, reserved)
    gs.players[0].declared_ready = True
    gs.phase = 'drawing'
    gs.current_turn = 0
    return gs


def pass_claims(gs):
    for idx in list(gs._pending_claims - gs._skipped_claims):
        if gs.phase == 'claiming':
            gs.skip_claim(idx)


def physical(gs):
    tiles = Counter(gs.wall + gs.treasure.revealed_tiles)
    for player in gs.players:
        tiles.update(player.hand)
        for meld in player.melds:
            tiles.update(meld)
        for egg in player.eggs:
            tiles.update(egg['tiles'])
    for pile in gs.discards:
        tiles.update(pile)
    if gs._pending_extension:
        tiles.update([gs._pending_extension['tile']])
    return tiles


def test_user_luxury_seven_pairs_has_one_base_factor_of_sixteen():
    result = score_hand(LUXURY, winning_tile='CIRCLES_9')
    assert result['seven_pairs'] and result['luxury_seven_pairs']
    assert result['total'] == 16
    assert {entry['name_cn']: entry['multiplier'] for entry in result['breakdown']} == {
        '豪七对': 16}
    before = list(LUXURY)
    before.remove('CIRCLES_9')
    assert waiting_tiles(before) == ['CIRCLES_9']


@pytest.mark.parametrize('hand', [
    ['BAMBOO_1'] * 4 + ['CIRCLES_9'] * 4 + ['CHARACTERS_3', 'CHARACTERS_4', 'RED'] * 2,
    ['BAMBOO_1'] * 4 + ['CIRCLES_9'] * 4 + ['CHARACTERS_3'] * 4 + ['RED'] * 2,
])
def test_multiple_quads_do_not_invent_double_or_triple_luxury_rates(hand):
    score = score_hand(hand)
    assert score['luxury_seven_pairs']
    assert next(entry for entry in score['breakdown'] if entry['name_cn'] == '豪七对')['multiplier'] == 16
    assert all(entry['name_cn'] != '小七对' for entry in score['breakdown'])


def test_luxury_pairs_still_require_three_suits_and_terminals_and_at_most_four_copies():
    assert not is_winning_hand(['BAMBOO_1'] * 4 + ['BAMBOO_2', 'BAMBOO_3', 'BAMBOO_4', 'BAMBOO_5', 'BAMBOO_6'] * 2)
    assert not is_winning_hand(['BAMBOO_2'] * 4 + ['BAMBOO_3', 'CIRCLES_2', 'CIRCLES_5', 'CHARACTERS_3', 'CHARACTERS_4'] * 2)
    assert not is_winning_hand(['BAMBOO_1'] * 6 + ['CIRCLES_2', 'CIRCLES_3', 'CHARACTERS_4', 'RED'] * 2)


def test_final_tile_luxury_win_is_checked_before_exhaustive_draw():
    hand = list(LUXURY)
    hand.remove('CIRCLES_9')
    gs = state_for(hand, reserved='CIRCLES_9')
    original = physical(gs)
    # Keep 13 wall tiles, with the winning fourth nine-dot at the front.
    for idx, tile in enumerate(gs.wall[13:]):
        gs.discards[idx % 4].append(tile)
    gs.wall = gs.wall[:13]
    assert physical(gs) == original
    assert gs.draw_tile(0) == 'CIRCLES_9'
    assert gs.remaining_tiles() == 12
    assert gs.phase == 'ended' and gs.winner == 'a' and gs.win_ron is False
    assert gs.han_total == 16
    assert physical(gs) == original


def test_ready_luxury_hand_offers_hu_and_rejects_kong_that_breaks_waits():
    hand = list(LUXURY)
    hand.remove('CIRCLES_9')
    gs = state_for(hand, reserved='CIRCLES_9')
    gs.draw_tile(0)
    assert 'win' in gs.get_available_actions(0)
    assert 'kong' not in gs.get_available_actions(0)
    assert gs.kong_options(0) == []
    before = gs.to_dict(0)
    with pytest.raises(ValueError):
        gs.claim_kong(0, 'CIRCLES_9')
    assert gs.to_dict(0) == before


def test_ready_concealed_kong_preserves_waits_and_draws_one_replacement():
    gs = state_for(SAFE_WAIT, reserved='BAMBOO_1')
    assert waiting_tiles(gs.players[0].hand) == ['RED']
    original = physical(gs)
    gs.draw_tile(0)
    assert gs.kong_options(0) == ['BAMBOO_1']
    before_wall = len(gs.wall)
    gs.claim_kong(0, 'BAMBOO_1')
    assert gs.players[0].melds == [['BAMBOO_1'] * 4]
    assert gs.players[0].concealed_kongs == {0}
    waiting = list(gs.players[0].hand)
    waiting.remove(gs.last_drawn_tile)
    assert waiting_tiles(waiting, gs.players[0].melds) == ['RED']
    assert len(gs.wall) == before_wall - 1 and physical(gs) == original


@pytest.mark.parametrize('preserves', [True, False])
def test_ready_added_kong_compares_full_wait_set_before_removing_its_draw(preserves):
    hand = SAFE_WAIT[3:] if preserves else [
        'BAMBOO_2', 'BAMBOO_3', 'CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4',
        'CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7', 'RED', 'RED']
    gs = state_for(hand, [['BAMBOO_1'] * 3], reserved='BAMBOO_1')
    original = physical(gs)
    expected = ['RED'] if preserves else ['BAMBOO_1', 'BAMBOO_4']
    assert waiting_tiles(hand, gs.players[0].melds) == expected
    gs.draw_tile(0)
    assert ('kong' in gs.get_available_actions(0)) is preserves
    if preserves:
        gs.claim_kong(0, 'BAMBOO_1')
        assert not gs.kong_chip_transfers
        pass_claims(gs)
        assert gs.players[0].melds == [['BAMBOO_1'] * 4]
        assert gs.kong_chip_transfers['a'] == 3
    else:
        snapshot = gs.to_dict(0)
        with pytest.raises(ValueError):
            gs.claim_kong(0, 'BAMBOO_1')
        assert gs.to_dict(0) == snapshot
    assert physical(gs) == original


@pytest.mark.parametrize('preserves', [True, False])
def test_ready_claimed_open_kong_keeps_waits_or_is_not_offered(preserves):
    hand = list(SAFE_WAIT if preserves else LUXURY)
    tile = 'BAMBOO_1' if preserves else 'CIRCLES_9'
    if not preserves:
        hand.remove(tile)
    gs = state_for(hand, reserved=tile)
    original = physical(gs)
    gs.current_turn = 1
    gs.draw_tile(1)
    gs.discard_tile(1, tile)
    assert ('kong' in gs.get_available_actions(0)) is preserves
    if preserves:
        gs.claim_kong(0, tile)
        pass_claims(gs)
        assert gs.players[0].melds == [[tile] * 4]
    else:
        assert 'win' in gs.get_available_actions(0)
        before = gs.to_dict(0)
        with pytest.raises(ValueError):
            gs.claim_kong(0, tile)
        assert gs.to_dict(0) == before
    assert physical(gs) == original


def test_ready_cannot_kong_an_older_quad_even_when_shape_would_be_valid():
    hand = SAFE_WAIT + ['BAMBOO_1']
    gs = state_for(hand)
    gs.phase = 'discarding'
    gs.last_drawn_tile = 'BAMBOO_9'
    assert gs.kong_options(0) == []


@pytest.mark.parametrize('from_discard', [False, True])
def test_dark_or_claimed_kong_cannot_reduce_three_waits_to_one(from_discard):
    eggs = [{'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST']},
            {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']},
            {'kind': 'nine', 'tiles': ['BAMBOO_9', 'CIRCLES_9', 'CHARACTERS_9']}]
    hand = ['BAMBOO_2'] * 3 + ['BAMBOO_3']
    assert waiting_tiles(hand, eggs=eggs) == ['BAMBOO_1', 'BAMBOO_3', 'BAMBOO_4']
    assert waiting_tiles(['BAMBOO_3'], [['BAMBOO_2'] * 4], eggs) == ['BAMBOO_3']
    gs = state_for(hand, reserved='BAMBOO_2', eggs=eggs)
    if from_discard:
        gs.current_turn = 1
        gs.draw_tile(1)
        gs.discard_tile(1, 'BAMBOO_2')
    else:
        gs.draw_tile(0)
    assert 'kong' not in gs.get_available_actions(0)
    original = gs.to_dict(0)
    with pytest.raises(ValueError):
        gs.claim_kong(0, 'BAMBOO_2')
    assert gs.to_dict(0) == original


@pytest.mark.parametrize('preserves', [False, True])
def test_real_websocket_reconnect_exposes_only_safe_kong_candidates(monkeypatch, preserves):
    from fastapi.testclient import TestClient
    from main import app
    hand = list(SAFE_WAIT if preserves else LUXURY)
    tile = 'BAMBOO_1' if preserves else 'CIRCLES_9'
    if not preserves:
        hand.remove(tile)
    gs = state_for(hand, reserved=tile)
    gs.draw_tile(0)
    manager = RoomManager()
    room = Room(gs.room_id, '豪七对', human_players=list('abcd'), seats=list('abcd'), host_id='a',
                managed=True, game_state=gs, status='playing', round_number=1, circles=8)
    manager._rooms[room.id] = room
    monkeypatch.setattr(api, 'room_manager', manager)
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(api, '_connections', {})
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, '_ai_takeover_tasks', {})
    with TestClient(app) as client:
        with client.websocket_connect(f'/ws/{room.id}/a') as socket:
            message = socket.receive_json()
            assert message['type'] == 'game_state'
            assert ('win' in message['state']['available_actions']) is not preserves
            assert ('kong' in message['state']['available_actions']) is preserves
            assert message['state']['kong_options'] == ([tile] if preserves else [])
