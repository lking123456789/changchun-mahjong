"""Eating a tile may never lead to four fixed sets and a single concealed wait."""
from copy import deepcopy

import pytest

from game.changchun_rules import is_winning_hand, score_hand, waiting_tiles
from game.game_state import GameState


CHOW = ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
WIND = {'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST']}
ONE = {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']}
NINE = {'kind': 'nine', 'tiles': ['BAMBOO_9', 'CIRCLES_9', 'CHARACTERS_9']}


def game():
    state = GameState('no-chow-single', list('abcd'))
    state.wall = ['CIRCLES_8'] * 40
    state.phase = 'discarding'
    state.current_turn = 0
    for player in state.players:
        player.hand = ['BAMBOO_2', 'CIRCLES_6', 'CHARACTERS_4']
    return state


def claim_window(state, tile):
    state.last_discard = tile
    state.last_discard_player = 3
    state.discards[3].append(tile)
    state._open_claim_window()


def resolve(state):
    for idx in list(state._pending_claims):
        if state.phase == 'claiming' and idx not in state._skipped_claims:
            state.skip_claim(idx)


def test_four_fixed_sets_with_chow_cannot_win_or_wait_even_without_meld_metadata():
    melds = [CHOW, ['CHARACTERS_7'] * 3]
    eggs = [WIND, ONE]
    assert not is_winning_hand(['RED', 'RED'], melds, eggs)
    assert score_hand(['RED', 'RED'], melds, eggs, winning_tile='RED') is None
    assert waiting_tiles(['RED'], melds, eggs) == []


def test_four_fixed_sets_without_chow_keep_single_wait_win():
    melds = [['CIRCLES_2'] * 3, ['CHARACTERS_7'] * 3]
    result = score_hand(['RED', 'RED'], melds, [WIND, ONE], winning_tile='RED')
    assert result and result['single_wait'] and result['all_pungs']
    assert waiting_tiles(['RED'], melds, [WIND, ONE]) == ['RED']


def test_chow_with_three_fixed_sets_keeps_ordinary_pair_wait():
    result = score_hand(['CHARACTERS_7'] * 3 + ['RED'] * 2, [CHOW], [WIND, ONE], winning_tile='RED')
    assert result and result['single_wait']


def test_cannot_take_first_chow_as_fourth_fixed_set():
    state = game(); player = state.players[0]
    player.eggs = deepcopy([WIND, ONE, NINE])
    player.hand = ['CIRCLES_2', 'CIRCLES_4', 'RED', 'GREEN']
    claim_window(state, 'CIRCLES_3')
    assert 'chow' not in state.get_available_actions(0)
    before = deepcopy(player)
    with pytest.raises(ValueError):
        state.claim_chow(0, ['CIRCLES_2', 'CIRCLES_4'])
    assert player.hand == before.hand and player.melds == before.melds


def test_chow_as_third_fixed_set_can_resolve_and_discard():
    state = game(); player = state.players[0]
    player.eggs = deepcopy([WIND, ONE])
    player.hand = ['CIRCLES_2', 'CIRCLES_4'] + ['CHARACTERS_7'] * 3 + ['RED', 'GREEN']
    claim_window(state, 'CIRCLES_3')
    assert 'chow' in state.get_available_actions(0)
    state.claim_chow(0, ['CIRCLES_2', 'CIRCLES_4']); resolve(state)
    assert player.melds == [CHOW]
    assert player.meld_sources[0]['kind'] == 'chow'
    state.discard_tile(0, 'GREEN')
    assert len(player.hand) == 4


@pytest.mark.parametrize('claim', ['pung', 'kong'])
def test_existing_chow_prevents_fourth_pung_or_open_kong(claim):
    state = game(); player = state.players[0]
    player.melds = [CHOW[:]]  # Intentionally no source metadata.
    player.eggs = deepcopy([WIND, ONE])
    player.hand = ['RED'] * (3 if claim == 'kong' else 2) + ['GREEN'] * (1 if claim == 'kong' else 2)
    claim_window(state, 'RED')
    assert claim not in state.get_available_actions(0)
    before = deepcopy(player)
    with pytest.raises(ValueError):
        state.claim_kong(0, 'RED') if claim == 'kong' else state.claim_pung(0)
    assert player.hand == before.hand and player.melds == before.melds and not state.payment_events


@pytest.mark.parametrize('claim', ['pung', 'kong'])
def test_without_chow_fourth_pung_or_open_kong_remains_available(claim):
    state = game(); player = state.players[0]
    player.eggs = deepcopy([WIND, ONE, NINE])
    player.hand = ['RED'] * (3 if claim == 'kong' else 2) + ['GREEN'] * (1 if claim == 'kong' else 2)
    claim_window(state, 'RED')
    assert claim in state.get_available_actions(0)
    state.claim_kong(0, 'RED') if claim == 'kong' else state.claim_pung(0)
    resolve(state)
    assert len(player.melds) + len(player.eggs) == 4
    assert len(player.hand) == 2


def test_existing_chow_blocks_new_fourth_concealed_kong_before_payment():
    state = game(); player = state.players[0]
    player.melds = [CHOW[:]]; player.eggs = deepcopy([WIND, ONE])
    player.hand = ['RED'] * 4 + ['GREEN']; state.last_drawn_tile = 'RED'
    assert state.kong_options(0) == []
    assert 'kong' not in state.get_available_actions(0)
    with pytest.raises(ValueError): state.claim_kong(0, 'RED')
    assert len(player.hand) == 5 and not state.payment_events


@pytest.mark.parametrize('phase', ['drawing', 'discarding'])
def test_existing_chow_blocks_fourth_egg_in_both_first_turn_windows(phase):
    state = game(); player = state.players[0]
    player.melds = [CHOW[:]]; player.eggs = deepcopy([WIND, ONE])
    player.hand = ['RED', 'GREEN', 'WHITE', 'CHARACTERS_7'] + ([] if phase == 'drawing' else ['CHARACTERS_8'])
    state.phase = phase
    player.egg_opportunity.skipped_by_pung() if phase == 'drawing' else player.egg_opportunity.drawn()
    assert state.egg_options(0) == []
    assert 'lay_egg' not in state.get_available_actions(0)
    with pytest.raises(ValueError): state.lay_egg(0, 'dragon', ['RED', 'GREEN', 'WHITE'])
    assert len(player.eggs) == 2 and not state.payment_events


def test_existing_chow_does_not_block_added_kong_or_egg_supplement():
    state = game(); player = state.players[0]
    player.melds = [CHOW[:], ['RED'] * 3]; player.eggs = deepcopy([WIND])
    player.hand = ['RED', 'NORTH', 'CHARACTERS_6', 'CHARACTERS_7', 'CHARACTERS_8']
    state.last_drawn_tile = 'CHARACTERS_8'
    assert state.kong_options(0) == ['RED']
    assert {'egg_index': 0, 'tile': 'NORTH'} in state.supplement_options(0)
    state.claim_kong(0, 'RED'); resolve(state)
    assert player.melds[1] == ['RED'] * 4
    assert len(player.melds) + len(player.eggs) == 3
    state.supplement_egg(0, 0, 'NORTH'); resolve(state)
    assert player.eggs[0]['tiles'][-1] == 'NORTH'
    assert len(player.hand) == 5


def test_old_illegal_single_state_cannot_ready_or_win_from_discard_or_treasure():
    state = game(); player = state.players[0]
    player.melds = [CHOW[:], ['CHARACTERS_7'] * 3]; player.eggs = deepcopy([WIND, ONE])
    player.hand = ['RED']; state.phase = 'drawing'; state.treasure.tile = 'RED'
    assert not state.can_declare_ready(0)
    player.declared_ready = True
    assert not state._try_tongbao(0)
    claim_window(state, 'RED')
    assert 'win' not in state.get_available_actions(0)
    state.phase = 'discarding'; player.hand.append('RED'); state.last_drawn_tile = 'RED'
    assert 'win' not in state.get_available_actions(0)
    state._after_draw(0)
    assert state.winner is None
