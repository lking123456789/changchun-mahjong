"""Pair, middle and unique-kind waits share one Changchun single-wait multiplier."""
import pytest
from copy import deepcopy

import game.changchun_rules as rules
from game.changchun_rules import score_hand, waiting_tiles
from game.game_state import GameState


EGGS = [
    {'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST']},
    {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']},
    {'kind': 'nine', 'tiles': ['BAMBOO_9', 'CIRCLES_9', 'CHARACTERS_9']},
]


def wan(numbers):
    return [f'CHARACTERS_{number}' for number in numbers]


def assert_single(result, expected=True):
    assert result is not None
    assert result['single_wait'] is expected
    entries = [entry for entry in result['breakdown'] if entry['name_cn'] == '单吊']
    assert len(entries) == int(expected)
    if expected:
        assert entries[0]['multiplier'] == 2


@pytest.mark.parametrize('winning_number', [2, 5])
def test_2345_both_pair_waits_count(winning_number):
    before = wan([2, 3, 4, 5])
    assert set(waiting_tiles(before, eggs=EGGS)) == set(wan([2, 5]))
    result = score_hand(before + wan([winning_number]), eggs=EGGS, winning_tile=wan([winning_number])[0])
    assert_single(result)
    assert result['total'] == 4  # Closed and single; no duplicate wait factor.


@pytest.mark.parametrize('winning_number', [2, 3])
def test_1113_middle_or_pair_wait_both_count(winning_number):
    before = wan([1, 1, 1, 3])
    assert set(waiting_tiles(before, eggs=EGGS)) == set(wan([2, 3]))
    result = score_hand(before + wan([winning_number]), eggs=EGGS, winning_tile=wan([winning_number])[0])
    assert_single(result)
    assert result['total'] == (16 if winning_number == 3 else 4)


def test_two_four_waiting_for_three_gets_middle_wait_factor_once():
    before = wan([2, 4]) + ['RED', 'RED']
    assert waiting_tiles(before, eggs=EGGS) == wan([3])
    result = score_hand(before + wan([3]), eggs=EGGS, winning_tile='CHARACTERS_3')
    assert_single(result)
    assert result['total'] == 4


def test_user_open_kong_and_wind_egg_screenshot_gets_middle_wait_without_closed():
    concealed = ['CIRCLES_1', 'CIRCLES_2', 'CIRCLES_3',
                 'CHARACTERS_2', 'CHARACTERS_3', 'CHARACTERS_4',
                 'CHARACTERS_7', 'CHARACTERS_7']
    result = score_hand(concealed, melds=[['BAMBOO_9'] * 4],
                        eggs=[{'kind': 'wind', 'tiles': ['BAMBOO_1', 'BAMBOO_1', 'WEST']}],
                        winning_tile='CHARACTERS_3')
    assert_single(result)
    assert result['total'] == 2
    assert [part['name_cn'] for part in result['breakdown']] == ['单吊']


@pytest.mark.parametrize('numbers,winning_number', [([1, 2], 3), ([8, 9], 7)])
def test_unique_edge_wait_counts_without_pair_or_middle_shape(numbers, winning_number):
    before = wan(numbers) + ['RED', 'RED']
    assert waiting_tiles(before, eggs=EGGS) == wan([winning_number])
    result = score_hand(before + wan([winning_number]), eggs=EGGS, winning_tile=wan([winning_number])[0])
    assert_single(result)
    assert result['total'] == 4


@pytest.mark.parametrize('winning_number', [1, 4])
def test_true_two_sided_wait_does_not_count(winning_number):
    before = wan([2, 3]) + ['RED', 'RED']
    assert set(waiting_tiles(before, eggs=EGGS)) == set(wan([1, 4]))
    result = score_hand(before + wan([winning_number]), eggs=EGGS, winning_tile=wan([winning_number])[0])
    assert_single(result, False)
    assert result['total'] == 2


@pytest.mark.parametrize('numbers,win', [([1,1,1,2],3), ([8,9,9,9],7)])
def test_edge_wait_counts_even_with_another_legal_wait(numbers, win):
    before = wan(numbers)
    assert len(waiting_tiles(before, eggs=EGGS)) == 2
    result = score_hand(before + wan([win]), eggs=EGGS, winning_tile=wan([win])[0])
    assert_single(result)
    assert result['total'] == 4


def test_screenshot_edge_three_circles_counts_single():
    hand = ['CIRCLES_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3'] + ['CHARACTERS_8'] * 3
    result = score_hand(hand, melds=[['BAMBOO_3'] * 3],
                        eggs=[{'kind':'dragon', 'tiles':['BAMBOO_1','GREEN','RED']}],
                        winning_tile='CIRCLES_3')
    assert_single(result)
    assert result['total'] == 2  # Self draw and dealer are separate payment factors.


def test_winning_on_pung_of_two_pair_wait_does_not_count_as_pair_wait():
    before = wan([5, 5]) + ['RED', 'RED']
    assert set(waiting_tiles(before, eggs=EGGS)) == {'CHARACTERS_5', 'RED'}
    result = score_hand(before + wan([5]), eggs=EGGS, winning_tile='CHARACTERS_5')
    assert_single(result, False)
    assert result['all_pungs'] and result['total'] == 8


def test_middle_tile_of_already_fixed_chow_does_not_count_for_pung_win():
    melds = [['BAMBOO_1', 'BAMBOO_2', 'BAMBOO_3']]
    eggs = EGGS[:2]
    before = ['BAMBOO_2', 'BAMBOO_2', 'RED', 'RED']
    assert set(waiting_tiles(before, melds, eggs)) == {'BAMBOO_2', 'RED'}
    result = score_hand(before + ['BAMBOO_2'], melds, eggs, winning_tile='BAMBOO_2')
    assert_single(result, False)
    assert result['total'] == 1


def test_mobao_uses_virtual_wait_shape_without_changing_physical_hand():
    state = GameState('virtual-bao-wait', list('abcd'))
    player = state.players[0]
    player.eggs = deepcopy(EGGS)
    player.declared_ready = True
    player.hand = wan([1, 1, 1, 3]) + ['NORTH']
    physical_hand = list(player.hand)
    state.current_turn = 0; state.phase = 'discarding'
    state.treasure.tile = state.last_drawn_tile = 'NORTH'
    state._after_draw(0)
    assert state.phase == 'winning' and state.winner is None
    state.declare_win(0)
    assert state.winner == 'a' and state.win_type == '摸宝胡'
    assert state.winning_tile == 'NORTH' and player.hand == physical_hand
    assert state.scoring_hand == wan([1, 1, 1, 3, 3])
    assert state.han_total == 64  # Closed ×2, all pungs ×4, single ×2, mo-bao ×4.
    assert len([part for part in state.han_breakdown if part['name_cn'] == '单吊']) == 1


def test_seven_pairs_unique_legal_kind_gets_single_wait_factor():
    pairs = ['BAMBOO_1', 'BAMBOO_2', 'CIRCLES_2', 'CIRCLES_3', 'CHARACTERS_3', 'CHARACTERS_4']
    before = pairs * 2 + ['RED']
    assert waiting_tiles(before) == ['RED']
    result = score_hand(before + ['RED'], winning_tile='RED')
    assert_single(result, False)
    assert result['seven_pairs'] and result['total'] == 8


def test_seven_pairs_option_does_not_force_single_if_another_legal_kind_exists(monkeypatch):
    # Isolate the scoring contract: under the current three-suit/pung limits the
    # familiar single-suit seven-pairs/standard mixed waits are not legal hands.
    # If legality later admits another kind, seven-pairs itself must not force it.
    pairs = ['BAMBOO_1', 'BAMBOO_2', 'CIRCLES_2', 'CIRCLES_3', 'CHARACTERS_3', 'CHARACTERS_4']
    monkeypatch.setattr(rules, 'is_winning_hand', lambda hand, *_args: hand[-1] == 'GREEN')
    result = score_hand(pairs * 2 + ['RED'] * 2, winning_tile='RED')
    assert_single(result, False)
    assert result['seven_pairs'] and result['total'] == 8


def test_unknown_or_absent_winning_tile_does_not_invent_a_wait():
    complete = wan([2, 3, 4]) + ['RED', 'RED']
    assert_single(score_hand(complete, eggs=EGGS), False)
    assert_single(score_hand(complete, eggs=EGGS, winning_tile='GREEN'), False)


def test_wait_check_does_not_mutate_hand_or_eggs_and_stops_at_second_kind(monkeypatch):
    complete = wan([1, 2, 3]) + ['RED', 'RED']
    original = list(complete)
    legal = rules.is_winning_hand
    checked = []
    def record(hand, melds, eggs):
        checked.append(hand[-1])
        return legal(hand, melds, eggs)
    monkeypatch.setattr(rules, 'is_winning_hand', record)
    result = score_hand(complete, eggs=EGGS, winning_tile='CHARACTERS_1')
    assert_single(result, False)
    assert checked[-1] == 'CHARACTERS_4'
    assert len(checked) < 33 and len(set(checked)) == len(checked)
    assert complete == original and all(len(egg['tiles']) == 3 for egg in EGGS)
