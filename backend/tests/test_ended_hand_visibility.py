"""Ended rivers stay inspectable without revealing every losing concealed hand."""
from copy import deepcopy
import pytest

from game.game_state import GameState


def table():
    gs = GameState('hand-privacy', list('abcd'))
    for idx, player in enumerate(gs.players):
        player.hand = [f'BAMBOO_{idx+1}'] * (idx+1)
        player.melds = [['RED'] * 4, ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']]
        player.concealed_kongs = {0}
    gs.treasure.tile = 'WHITE'
    gs.treasure.revealed_tiles = ['EAST', 'WHITE']
    return gs


@pytest.mark.parametrize('winner', [None, 'a', 'b', 'c', 'd'])
@pytest.mark.parametrize('viewer', [None, 0, 1, 2, 3])
def test_ended_reveals_only_viewer_and_winner_but_all_fixed_groups(winner, viewer):
    gs = table()
    gs.phase = 'ended'
    gs.winner = winner
    snapshot = gs.to_dict(viewer)
    for idx, player in enumerate(snapshot['players']):
        if idx == viewer or player['id'] == winner:
            assert player['hand'] == {'hidden': False, 'tiles': gs.players[idx].hand}
        else:
            assert player['hand'] == {'hidden': True, 'count': len(gs.players[idx].hand)}
            assert 'tiles' not in player['hand']
        assert player['melds'] == gs.players[idx].melds
    assert snapshot['treasure']['active_tile'] == 'WHITE'


@pytest.mark.parametrize('phase', ['drawing', 'discarding', 'claiming', 'winning'])
def test_unsettled_states_keep_other_hands_and_concealed_kongs_private(phase):
    gs = table()
    gs.phase = phase
    # Even a stale winner ID cannot expose a hand before the state ends.
    gs.winner = 'a'
    snapshot = gs.to_dict(1)
    assert snapshot['players'][1]['hand']['hidden'] is False
    for idx in (0, 2, 3):
        assert snapshot['players'][idx]['hand'] == {'hidden': True, 'count': len(gs.players[idx].hand)}
        assert snapshot['players'][idx]['melds'][0] == [None] * 4
    assert snapshot['treasure']['active_tile'] is None


def test_revealed_winning_hand_is_a_copy_not_mutable_game_state():
    gs = table()
    gs.phase = 'ended'
    gs.winner = 'a'
    original = deepcopy(gs.players[0].hand)
    snapshot = gs.to_dict(1)
    snapshot['players'][0]['hand']['tiles'].append('GREEN')
    assert gs.players[0].hand == original
