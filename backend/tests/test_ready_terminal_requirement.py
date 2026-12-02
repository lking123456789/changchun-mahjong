import pytest
from game.game_state import GameState
from game.changchun_rules import score_hand, waiting_tiles


@pytest.mark.parametrize('partial,winning', [([7,8],9), ([2,3],1)])
def test_missing_terminal_blocks_ready_but_actual_win_is_single(partial, winning):
    game = GameState('synthetic', list('abcd'))
    game.current_turn = 0
    game.phase = 'drawing'
    player = game.players[0]
    player.hand = (['BAMBOO_2'] * 3 + ['CIRCLES_5'] * 3
                   + ['CHARACTERS_6'] * 3 + ['CIRCLES_8'] * 2
                   + [f'CHARACTERS_{n}' for n in partial])
    tile = f'CHARACTERS_{winning}'
    assert waiting_tiles(player.hand) == [tile]
    assert not game.can_declare_ready(0)
    assert 'ready' not in game.get_available_actions(0)
    with pytest.raises(ValueError):
        game.declare_ready(0)
    assert not player.declared_ready
    result = score_hand(player.hand + [tile], winning_tile=tile)
    assert result['single_wait']
    assert result['total'] == 4  # Closed x2, single x2.
    # Having a terminal already permits ordinary two-sided ready declaration.
    player.hand[:3] = ['BAMBOO_1'] * 3
    assert game.can_declare_ready(0)
