import pytest
from game.game_state import GameState


@pytest.mark.parametrize('seat', [1,2,3])
@pytest.mark.parametrize('closed', [False,True])
def test_first_pung_keeps_unused_egg_window_but_never_reopens_it(seat, closed):
    game=GameState('synthetic',list('abcd'))
    player=game.players[seat]
    player.hand=['SOUTH']*2+['RED','GREEN','WHITE']+['BAMBOO_2']*3+['CIRCLES_2']*3+['CHARACTERS_3']*2
    if closed: player.egg_opportunity.finish()
    game.discards[0]=['SOUTH'];game.last_discard='SOUTH';game.last_discard_player=0
    game.phase='claiming';game._best_claim={'player_idx':seat,'type':'pung'}
    game._resolve_claims()
    assert game.current_turn==seat and game.phase=='discarding'
    assert ('lay_egg' in game.get_available_actions(seat)) is (not closed)
    if closed:
        with pytest.raises(ValueError):game.lay_egg(seat,'dragon',['RED','GREEN','WHITE'])
    else:
        game.lay_egg(seat,'dragon',['RED','GREEN','WHITE'])
        assert player.eggs==[{'kind':'dragon','tiles':['RED','GREEN','WHITE']}]
        assert len(player.melds)==1
        game.finish_eggs(seat)
        assert not game.egg_options(seat)


@pytest.mark.parametrize('closed',[False,True])
def test_first_chow_keeps_unused_egg_opportunity(closed):
    game=GameState('synthetic',list('abcd'))
    player=game.players[1]
    player.hand=['BAMBOO_2','BAMBOO_3','RED','GREEN','WHITE']+['CIRCLES_2']*3+['CHARACTERS_3']*3+['CIRCLES_8']*2
    if closed:player.egg_opportunity.finish()
    game.discards[0]=['BAMBOO_1'];game.last_discard='BAMBOO_1';game.last_discard_player=0
    game.phase='claiming';game._best_claim={'player_idx':1,'type':'chow','tiles':['BAMBOO_2','BAMBOO_3']}
    game._resolve_claims()
    assert ('lay_egg' in game.get_available_actions(1)) is (not closed)
    if closed:
        with pytest.raises(ValueError):game.lay_egg(1,'dragon',['RED','GREEN','WHITE'])
    else:
        game.lay_egg(1,'dragon',['RED','GREEN','WHITE'])
        assert len(player.eggs)==1 and len(player.melds)==1
        # Existing chow restriction still forbids adding a fourth fixed group.
        player.melds.append(['CIRCLES_2']*3)
        player.hand=['EAST','SOUTH','WEST','CHARACTERS_3','CHARACTERS_3']
        assert not game.egg_options(1)
        with pytest.raises(ValueError):game.lay_egg(1,'wind',['EAST','SOUTH','WEST'])
