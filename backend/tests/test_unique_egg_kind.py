import pytest
from game.game_state import GameState


@pytest.mark.parametrize('kind,tiles', [
    ('wind',['EAST','SOUTH','WEST']),
    ('dragon',['RED','GREEN','WHITE']),
    ('one',['BAMBOO_1','CIRCLES_1','CHARACTERS_1']),
    ('nine',['BAMBOO_9','CIRCLES_9','CHARACTERS_9']),
])
def test_each_egg_kind_once_and_leftovers_are_supplements(kind, tiles):
    game = GameState('synthetic',list('abcd'))
    player = game.players[0]
    player.hand = tiles * 2
    game.phase = 'discarding'
    game.current_turn = 0
    player.egg_opportunity.drawn()
    game.lay_egg(0,kind,tiles)
    assert all(option['kind'] != kind for option in game.egg_options(0))
    before = list(player.hand), list(game.payment_events)
    with pytest.raises(ValueError):
        game.lay_egg(0,kind,tiles)
    assert (player.hand,game.payment_events) == before
    assert len(player.eggs) == 1
    # Explicitly finish other categories before supplements become available.
    game.finish_eggs(0)
    assert {o['tile'] for o in game.supplement_options(0)} == set(tiles)


def test_other_categories_remain_available_after_wind_egg():
    game = GameState('synthetic',list('abcd'))
    player = game.players[0]
    player.hand = ['EAST','SOUTH','WEST'] * 2 + ['RED','GREEN','WHITE']
    game.phase='discarding';game.current_turn=0;player.egg_opportunity.drawn()
    game.lay_egg(0,'wind',['EAST','SOUTH','WEST'])
    assert {o['kind'] for o in game.egg_options(0)} == {'dragon'}
    assert not game.supplement_options(0)
    game.lay_egg(0,'dragon',['RED','GREEN','WHITE'])
    assert not game.egg_options(0)
    assert {o['egg_index'] for o in game.supplement_options(0)} == {0}
