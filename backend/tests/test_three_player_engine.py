"""Three-player tables keep the full Changchun deck and pay only real seats."""
from collections import Counter

import pytest

from game.changchun import win_payments
from game.changchun_rules import waiting_tiles
from game.game_state import GameState
from game.settlement import build_settlement


WAIT = (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
        + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
        + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9'] + ['RED'])
LUXURY = (['BAMBOO_8'] * 2 + ['BAMBOO_9'] * 2 + ['CIRCLES_3'] * 2
          + ['CIRCLES_5'] * 2 + ['CIRCLES_9'] * 4 + ['CHARACTERS_3'] * 2)
NEAR_WAIT = (['BAMBOO_1', 'BAMBOO_3', 'CHARACTERS_1', 'CHARACTERS_2', 'CHARACTERS_3',
              'CIRCLES_4', 'CIRCLES_5', 'CIRCLES_6'] + ['CIRCLES_9'] * 3 + ['GREEN'] * 2)
FAR_WAIT = (['BAMBOO_1', 'BAMBOO_3', 'CIRCLES_4', 'CIRCLES_5', 'CIRCLES_6',
             'CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7'] + ['CHARACTERS_9'] * 3 + ['RED'] * 2)
NO_CALL = ['RED', 'GREEN', 'WHITE', 'NORTH', 'WEST', 'SOUTH', 'EAST', 'BAMBOO_7',
           'BAMBOO_8', 'CIRCLES_9', 'CHARACTERS_2', 'CHARACTERS_4', 'CHARACTERS_6']


def physical(game):
    tiles = Counter(game.wall + game.treasure.revealed_tiles)
    for player in game.players:
        tiles.update(player.hand)
        for meld in player.melds:
            tiles.update(meld)
        for egg in player.eggs:
            tiles.update(egg['tiles'])
    for pile in game.discards:
        tiles.update(pile)
    if game._pending_extension:
        tiles.update([game._pending_extension['tile']])
    return tiles


def all_pass(game):
    for index in list(game._pending_claims - game._skipped_claims):
        if game.phase == 'claiming':
            game.skip_claim(index)


def staged(hands, *, current=0, phase='discarding'):
    """Place only real deck tiles in a synthetic scenario, retaining all 136."""
    game = GameState('three-player-test', list('abc'))
    game.wall.sort()
    for player, hand in zip(game.players, hands):
        player.hand = list(hand)
        for tile in hand:
            game.wall.remove(tile)
    game.current_turn = current
    game.phase = phase
    assert sum(physical(game).values()) == 136
    return game


@pytest.mark.parametrize('dealer', range(3))
def test_three_seat_initial_deal_has_all_136_tiles_and_no_north_player(dealer):
    game = GameState('three-deal', list('abc'), dealer_idx=dealer)
    original = Counter(game.wall)
    game.deal_initial_tiles()
    assert game.player_count == 3
    assert [len(p.hand) for p in game.players] == [14 if i == dealer else 13 for i in range(3)]
    assert len(game.wall) == 96
    assert len(game.discards) == 3
    assert physical(game) == original and sum(original.values()) == 136
    assert original['NORTH'] == 4
    assert game.current_turn == dealer and game.phase == 'discarding'
    for viewer in (None, 0, 1, 2):
        state = game.to_dict(viewer)
        assert state['player_count'] == len(state['players']) == len(state['discards']) == 3
        assert [p['hand']['hidden'] for p in state['players']] == [i != viewer for i in range(3)]
    for bad in (-1, 3, True):
        with pytest.raises(ValueError):
            game.get_available_actions(bad)


@pytest.mark.parametrize('dealer', [-1, 3, True, 1.0])
def test_three_seat_constructor_rejects_nonexistent_dealer(dealer):
    with pytest.raises(ValueError):
        GameState('bad-dealer', list('abc'), dealer_idx=dealer)


def test_three_player_claim_window_has_only_two_responders_and_wraps_to_east():
    game = staged([NO_CALL, NO_CALL, ['BAMBOO_2']], current=2)
    game.discard_tile(2, 'BAMBOO_2')
    assert game._pending_claims == {0, 1}
    with pytest.raises(ValueError):
        game.skip_claim(3)
    all_pass(game)
    assert game.current_turn == 0 and game.phase == 'drawing'


@pytest.mark.parametrize('nearest_first', [True, False])
def test_three_player_nearest_win_wraps_and_does_not_depend_on_response_order(nearest_first):
    game = staged([NEAR_WAIT, FAR_WAIT, NO_CALL + ['BAMBOO_2']], current=2)
    original = physical(game)
    game.discard_tile(2, 'BAMBOO_2')
    assert 'win' in game.get_available_actions(0) and 'win' in game.get_available_actions(1)
    if not nearest_first:
        game.declare_win(1)
        assert game.phase == 'claiming'
    game.declare_win(0)
    assert game.phase == 'ended' and game.winner == 'a' and game.win_discarder_idx == 2
    assert physical(game) == original


def test_three_player_pung_beats_chow_immediately_and_preserves_skipped_egg_window():
    game = staged([['BAMBOO_1', 'BAMBOO_3', 'RED', 'GREEN', 'WHITE'],
                   ['BAMBOO_2'] * 2 + ['CIRCLES_2'], ['BAMBOO_2']], current=2)
    original = physical(game)
    game.discard_tile(2, 'BAMBOO_2')
    assert 'chow' in game.get_available_actions(0)
    game.claim_pung(1)
    assert game.phase == 'discarding' and game.current_turn == 1
    assert game.players[0].egg_opportunity.skipped
    assert not game._pending_claims and physical(game) == original
    game.current_turn, game.phase = 0, 'drawing'
    assert game.egg_options(0)
    with pytest.raises(ValueError):
        game.draw_tile(0)
    game.lay_egg(0, 'dragon', ['RED', 'GREEN', 'WHITE'])
    assert game.kong_chip_transfers == {'a': 2, 'b': -1, 'c': -1}
    assert physical(game) == original


def test_three_player_pung_waits_only_for_higher_win():
    game = staged([NEAR_WAIT, ['BAMBOO_2'] * 2, ['BAMBOO_2']], current=2)
    game.discard_tile(2, 'BAMBOO_2')
    game.claim_pung(1)
    assert game.phase == 'claiming'
    assert set(game.get_available_actions(0)) == {'skip', 'win'}
    game.declare_win(0)
    assert game.winner == 'a' and not game.players[1].melds


def test_chow_only_from_previous_actual_seat_in_three_player_table():
    game = staged([['BAMBOO_1', 'BAMBOO_3'], ['BAMBOO_1', 'BAMBOO_3'], ['BAMBOO_2']], current=2)
    original = physical(game)
    game.discard_tile(2, 'BAMBOO_2')
    assert 'chow' in game.get_available_actions(0)
    assert 'chow' not in game.get_available_actions(1)
    with pytest.raises(ValueError):
        game.claim_chow(1, ['BAMBOO_1', 'BAMBOO_3'])
    game.claim_chow(0, ['BAMBOO_1', 'BAMBOO_3'])
    assert game.phase == 'discarding' and game.current_turn == 0
    assert physical(game) == original


def test_egg_and_supplement_charge_two_others_once_and_replacement_is_from_tail():
    game = staged([['EAST', 'SOUTH', 'WEST', 'NORTH', 'CIRCLES_2'], [], []])
    original = physical(game)
    game.players[0].egg_opportunity.drawn()
    game.lay_egg(0, 'wind', ['EAST', 'SOUTH', 'WEST'])
    assert game.kong_chip_transfers == {'a': 2, 'b': -1, 'c': -1}
    tail, count = game.wall[-1], len(game.wall)
    game.supplement_egg(0, 0, 'NORTH')
    assert game._pending_claims == {1, 2}
    assert game.kong_chip_transfers == {'a': 2, 'b': -1, 'c': -1}
    all_pass(game)
    assert game.last_drawn_tile == tail and len(game.wall) == count - 1
    assert game.kong_chip_transfers == {'a': 4, 'b': -2, 'c': -2}
    assert [e['reason'] for e in game.payment_events] == ['下蛋', '补蛋']
    ledger = build_settlement(game, game.kong_chip_transfers)
    assert ledger['player_count'] == 3
    assert [r['egg_units'] for r in ledger['rows']] == [2, 0, 0]
    assert [r['egg_net'] for r in ledger['rows']] == [4, -2, -2]
    assert all(sum(event['deltas'].values()) == 0 for event in ledger['events'])
    assert physical(game) == original


@pytest.mark.parametrize('concealed,tile,amount', [
    (False, 'EAST', 1), (True, 'EAST', 2), (False, 'RED', 2), (True, 'RED', 4),
])
def test_three_player_kongs_charge_two_others_and_keep_concealed_privacy(concealed, tile, amount):
    hands = [[tile] * 4 + ['CIRCLES_2'], [], []] if concealed else [[tile], [tile] * 3, []]
    game = staged(hands)
    original = physical(game)
    count = len(game.wall)
    actor = 0 if concealed else 1
    if concealed:
        game.last_drawn_tile = tile
        game.claim_kong(0, tile)
        assert game.to_dict(1)['players'][0]['melds'] == [[None] * 4]
    else:
        game.discard_tile(0, tile)
        game.claim_kong(1, tile)
    assert game.phase == 'discarding' and game.current_turn == actor
    assert len(game.wall) == count - 1 and physical(game) == original
    expected = [2 * amount if i == actor else -amount for i in range(3)]
    assert list(game.kong_chip_transfers.values()) == expected
    ledger = build_settlement(game, game.kong_chip_transfers)
    assert [r['kong_net'] for r in ledger['rows']] == expected
    assert sum(expected) == 0


@pytest.mark.parametrize('extension', ['egg', 'kong'])
def test_three_player_rob_extension_does_not_charge_or_draw_replacement(extension):
    offered = 'RED' if extension == 'egg' else 'BAMBOO_2'
    game = staged([[offered], WAIT if extension == 'egg' else NEAR_WAIT, []])
    if extension == 'egg':
        tiles = ['RED', 'GREEN', 'WHITE']
        game.players[0].eggs = [{'kind': 'dragon', 'tiles': tiles}]
    else:
        tiles = [offered] * 3
        game.players[0].melds = [tiles]
    for tile in tiles:
        game.wall.remove(tile)
    original, count = physical(game), len(game.wall)
    game.last_drawn_tile = offered
    if extension == 'egg':
        game.supplement_egg(0, 0, offered)
    else:
        game.claim_kong(0, offered)
    game.declare_win(1)
    assert game.winner == 'b' and game.win_discarder_idx == 0
    assert not game.kong_chip_transfers and not game.payment_events
    assert len(game.wall) == count and physical(game) == original


@pytest.mark.parametrize('count', [3, 4])
@pytest.mark.parametrize('with_treasure', [False, True])
def test_final_cycle_has_exactly_one_draw_per_actual_player_then_keeps_twelve(count, with_treasure):
    game = GameState('last-cycle', list('abcd')[:count], dealer_idx=count - 1)
    game.wall = ['BAMBOO_8'] * (12 + count - int(with_treasure))
    if with_treasure:
        game.treasure.tile = 'WHITE'
        game.treasure.revealed_tiles = ['WHITE']
    for turn in range(count):
        index = (count - 1 + turn) % count
        assert game.current_turn == index and game.phase == 'drawing'
        game.draw_tile(index)
        assert game.players[index].hand == ['BAMBOO_8']
        assert game.final_round and not any(game.discards)
    assert game.phase == 'ended' and game.winner is None and game.remaining_tiles() == 12


def test_three_player_sixteen_remaining_still_requires_a_discard_before_last_cycle():
    game = staged([[], [], []], phase='drawing')
    game.wall = ['BAMBOO_8'] * 16
    game.draw_tile(0)
    assert not game.final_round and game.phase == 'discarding' and game.remaining_tiles() == 15
    game.discard_tile(0, 'BAMBOO_8')
    all_pass(game)
    for index in (1, 2, 0):
        game.draw_tile(index)
    assert game.phase == 'ended' and game.remaining_tiles() == 12
    assert game.discards == [['BAMBOO_8'], [], []]


def test_three_player_last_tile_luxury_win_takes_precedence_over_draw_and_no_unsafe_kong():
    hand = list(LUXURY)
    hand.remove('CIRCLES_9')
    game = staged([hand, [], []], phase='drawing')
    game.players[0].declared_ready = True
    game.wall.remove('CIRCLES_9')
    game.wall.insert(0, 'CIRCLES_9')
    for i, tile in enumerate(game.wall[13:]):
        game.discards[i % 3].append(tile)
    game.wall = game.wall[:13]
    original = physical(game)
    game.draw_tile(0)
    assert game.remaining_tiles() == 12 and game.phase == 'ended' and game.winner == 'a'
    assert game.han_total == 16
    assert next(row['multiplier'] for row in game.han_breakdown if row['name_cn'] == '豪七对') == 16
    assert physical(game) == original


def test_three_player_ready_kong_keeps_the_same_waits():
    game = staged([WAIT, [], []], phase='drawing')
    original = physical(game)
    game.players[0].declared_ready = True
    game.wall.remove('BAMBOO_1')
    game.wall.insert(0, 'BAMBOO_1')
    game.draw_tile(0)
    assert game.kong_options(0) == ['BAMBOO_1']
    game.claim_kong(0, 'BAMBOO_1')
    hand = list(game.players[0].hand)
    hand.remove(game.last_drawn_tile)
    assert waiting_tiles(hand, game.players[0].melds) == ['RED']
    assert game.kong_chip_transfers == {'a': 4, 'b': -2, 'c': -2}
    assert physical(game) == original


@pytest.mark.parametrize('kind,factor', [('通宝胡', 8), ('摸宝胡', 4)])
def test_three_player_bao_keeps_confirmation_visibility_and_includes_self_draw(kind, factor):
    game = staged([WAIT, [], []], phase='drawing')
    original = physical(game)
    if kind == '通宝胡':
        game.wall.remove('RED')
        game.wall.append('RED')
        game.declare_ready(0)
    else:
        game.players[0].declared_ready = True
        for _ in range(2):
            game.wall.remove('CIRCLES_8')
        game.wall.insert(0, 'CIRCLES_8')
        game.treasure.tile = 'CIRCLES_8'
        game.treasure.revealed_tiles = ['CIRCLES_8']
        game.draw_tile(0)
    assert game.phase == 'winning' and game.winner is None
    assert game.get_available_actions(0) == ['win']
    assert game.get_available_actions(1) == game.get_available_actions(2) == []
    for viewer in (None, 1, 2):
        state = game.to_dict(viewer)
        assert state['pending_bao_win'] is None and state['treasure']['active_tile'] is None
    assert physical(game) == original
    game.declare_win(0)
    assert game.han_total == 4 * factor and game.win_type == kind
    assert game.to_dict(1)['treasure']['active_tile'] == game.treasure.tile
    delta = win_payments(0, 0, game.han_total, win_type=kind, player_count=3)
    assert delta == [4 * game.han_total, -2 * game.han_total, -2 * game.han_total]
    ledger = build_settlement(game, dict(zip('abc', delta)))
    assert ledger['self_draw_included'] and ledger['total_base'] == 4
    assert physical(game) == original


def test_four_identical_winds_never_trigger_four_winds_bonus_on_three_player_table():
    game = staged([['EAST'] * 2, ['EAST'], ['EAST']])
    for index in (0, 1, 2, 0):
        game.current_turn, game.phase = index, 'discarding'
        game.discard_tile(index, 'EAST')
        all_pass(game)
    assert not game.four_winds_paid and not game.payment_events
    assert not game.kong_chip_transfers


@pytest.mark.parametrize('winner,discarder,base', [(1, 2, 4), (1, 0, 5), (0, 1, 6)])
def test_three_player_unready_discard_cover_is_four_five_or_six(winner, discarder, base):
    delta = win_payments(winner, 0, 8, discarder, False, player_count=3)
    assert len(delta) == 3 and sum(delta) == 0
    assert delta[winner] == base * 8 and delta[discarder] == -base * 8
    assert delta[3 - winner - discarder] == 0


@pytest.mark.parametrize('winner,discarder,expected', [
    (1, 2, [-2, 4, -2]), (1, 0, [-4, 5, -1]), (0, 1, [6, -4, -2]),
])
def test_three_player_ready_discard_each_pays_own_share(winner, discarder, expected):
    assert win_payments(winner, 0, 1, discarder, True, player_count=3) == expected


@pytest.mark.parametrize('winner,win_type,expected', [
    (0, '自摸', [8, -4, -4]), (1, '自摸', [-4, 6, -2]),
    (0, '通宝胡', [4, -2, -2]), (1, '通宝胡', [-2, 3, -1]),
    (0, '摸宝胡', [4, -2, -2]), (1, '摸宝胡', [-2, 3, -1]),
])
def test_three_player_self_draw_and_bao_base_shares(winner, win_type, expected):
    assert win_payments(winner, 0, 1, win_type=win_type, player_count=3) == expected


@pytest.mark.parametrize('kwargs', [
    {'player_count': 2}, {'player_count': 5}, {'player_count': 3.0},
    {'player_count': 3, 'winner': 3}, {'player_count': 3, 'dealer': 3},
    {'player_count': 3, 'discarder': 3, 'discarder_ready': False},
])
def test_payment_rejects_nonexistent_seats(kwargs):
    with pytest.raises(ValueError):
        win_payments(**{'winner': 0, 'dealer': 0, 'multiplier': 1, **kwargs})
