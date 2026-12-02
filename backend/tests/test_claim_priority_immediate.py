"""Resolve as soon as no outstanding legal choice can beat the selected call."""
from collections import Counter
import pytest
from game.game_state import GameState

TILE = 'BAMBOO_2'
WIN_FAR = ['BAMBOO_1','BAMBOO_3','CIRCLES_4','CIRCLES_5','CIRCLES_6',
           'CHARACTERS_5','CHARACTERS_6','CHARACTERS_7'] + ['CHARACTERS_9']*3 + ['RED']*2
WIN_NEAR = ['BAMBOO_1','BAMBOO_3','CHARACTERS_1','CHARACTERS_2','CHARACTERS_3',
            'CIRCLES_4','CIRCLES_5','CIRCLES_6'] + ['CIRCLES_9']*3 + ['GREEN']*2
CHOW_ONLY = ['BAMBOO_1','BAMBOO_3','CIRCLES_7','CIRCLES_7','CIRCLES_8','CIRCLES_8',
             'CHARACTERS_1','CHARACTERS_2','CHARACTERS_4','CHARACTERS_6','EAST','NORTH','GREEN']
NO_CALL = ['RED','GREEN','WHITE','NORTH','WEST','SOUTH','EAST','BAMBOO_7','BAMBOO_8',
           'CIRCLES_9','CHARACTERS_2','CHARACTERS_4','CHARACTERS_6']

def table(*, far_win=False, near_win=False, kong=False):
    game = GameState('priority',list('abcd'))
    hands = [None, list(WIN_NEAR if near_win else CHOW_ONLY),
             [TILE]*(3 if kong else 2) + ['CIRCLES_1','CIRCLES_1','CIRCLES_4','CIRCLES_5',
             'CIRCLES_7','CIRCLES_8','CHARACTERS_1','CHARACTERS_3','CHARACTERS_5','EAST','SOUTH'][:10 if kong else 11],
             list(WIN_FAR if far_win else NO_CALL)]
    for index in range(1,4):
        game.players[index].hand = hands[index]
        for tile in hands[index]: game.wall.remove(tile)
    game.wall.remove(TILE)
    game.players[0].hand = [TILE]+[game.wall.pop(0) for _ in range(13)]
    game.phase='discarding';game.current_turn=0
    game.discard_tile(0,TILE)
    return game

def physical(game):
    count=Counter(game.wall+game.treasure.revealed_tiles)
    for player in game.players:
        count.update(player.hand)
        for meld in player.melds: count.update(meld)
        for egg in player.eggs: count.update(egg['tiles'])
    for pile in game.discards: count.update(pile)
    if game._pending_extension: count.update([game._pending_extension['tile']])
    return count

def test_pung_finishes_without_waiting_for_the_player_who_can_only_chow():
    game=table();before=physical(game)
    assert set(game.get_available_actions(1))=={'chow','skip'}
    game.claim_pung(2)
    assert game.phase=='discarding' and game.current_turn==2
    assert game.players[2].melds==[[TILE]*3]
    assert game.discards[0]==[] and not game._pending_claims
    assert physical(game)==before

def test_kong_finishes_and_draws_tail_once_without_waiting_for_chow():
    game=table(kong=True);before=physical(game);wall=len(game.wall)
    game.claim_kong(2,TILE)
    assert game.phase=='discarding' and game.current_turn==2
    assert game.players[2].melds==[[TILE]*4] and len(game.wall)==wall-1
    assert game.kong_chip_transfers=={'a':-1,'b':-1,'c':3,'d':-1}
    assert physical(game)==before

@pytest.mark.parametrize('answer',['win','skip'])
def test_pung_still_waits_for_a_possible_win_but_closes_the_lower_chow(answer):
    game=table(far_win=True);before=physical(game)
    generation,deadline=game.claim_generation,game.claim_opened_at
    game.claim_pung(2)
    assert game.phase=='claiming'
    assert game.get_available_actions(1)==[]
    assert set(game.get_available_actions(3))=={'win','skip'}
    with pytest.raises(ValueError):game.claim_chow(1,['BAMBOO_1','BAMBOO_3'])
    assert (game.claim_generation,game.claim_opened_at)==(generation,deadline)
    if answer=='win':
        game.declare_win(3)
        assert game.phase=='ended' and game.winner=='d'
        assert not game.players[2].melds
    else:
        game.skip_claim(3)
        assert game.phase=='discarding' and game.current_turn==2
    assert physical(game)==before

def test_chow_waits_for_higher_choices_then_finishes_when_they_pass():
    game=table(far_win=True)
    game.claim_chow(1,['BAMBOO_1','BAMBOO_3'])
    assert game.phase=='claiming'
    game.skip_claim(2)
    assert game.phase=='claiming'
    game.skip_claim(3)
    assert game.phase=='discarding' and game.current_turn==1
    assert game.players[1].melds==[['BAMBOO_1',TILE,'BAMBOO_3']]

def test_nearest_win_is_immediate_even_if_a_farther_player_can_also_win():
    game=table(near_win=True,far_win=True);before=physical(game)
    assert 'win' in game.get_available_actions(3)
    game.declare_win(1)
    assert game.phase=='ended' and game.winner=='b'
    with pytest.raises(ValueError):game.declare_win(3)
    assert physical(game)==before

@pytest.mark.parametrize('answer',['win','skip'])
def test_farther_win_waits_only_for_a_nearer_possible_winner(answer):
    game=table(near_win=True,far_win=True)
    game.declare_win(3)
    assert game.phase=='claiming'
    assert game.get_available_actions(2)==[]
    assert set(game.get_available_actions(1))=={'win','skip'}
    if answer=='win':game.declare_win(1)
    else:game.skip_claim(1)
    assert game.phase=='ended' and game.winner==('b' if answer=='win' else 'd')

def test_nearest_priority_wraps_around_the_four_seats():
    game=table(near_win=True,far_win=True)
    game.players=game.players[2:]+game.players[:2]
    game.discards=game.discards[2:]+game.discards[:2]
    game.dealer_idx=game.current_turn=game.last_discard_player=2
    game._open_claim_window()
    game.declare_win(3)
    assert game.winner=='b' and game.phase=='ended'

def test_no_selected_call_still_waits_for_other_valid_decisions():
    game=table()
    game.skip_claim(3);game.skip_claim(1)
    assert game.phase=='claiming' and game._best_claim is None
    game.skip_claim(2)
    assert game.phase=='drawing' and game.current_turn==1

def test_only_actions_that_can_beat_a_selected_call_remain_available():
    game=table(near_win=True,far_win=True)
    assert 'chow' in game.get_available_actions(1)
    game.claim_pung(2)
    assert set(game.get_available_actions(1))=={'skip','win'}
    assert set(game.get_available_actions(3))=={'skip','win'}
