from game.ai_player import AIPlayer
from game.changchun_rules import waiting_tiles

def test_ai_keeps_the_only_terminal_honor():
    hand=['EAST','BAMBOO_2','BAMBOO_3','BAMBOO_4','BAMBOO_6','CIRCLES_2','CIRCLES_3','CIRCLES_4','CIRCLES_6','CHARACTERS_2','CHARACTERS_3','CHARACTERS_4','RED','RED']
    # The dragon pair already supplies a terminal/honor; use a non-honor pair.
    hand[-2:]=['CHARACTERS_6','CHARACTERS_6']
    assert AIPlayer().choose_discard(hand,[],[])!='EAST'

def test_ai_keeps_last_tile_of_required_suit():
    hand=['BAMBOO_8']+['CIRCLES_2']*3+['CIRCLES_3','CIRCLES_4','CIRCLES_5']+['CHARACTERS_3','CHARACTERS_4','CHARACTERS_5']+['RED','RED','EAST','WHITE']
    assert AIPlayer().choose_discard(hand,[],[])!='BAMBOO_8'

def test_ai_uses_eggs_and_preserves_legal_wait():
    eggs=[{'kind':'one','tiles':['BAMBOO_1','CIRCLES_1','CHARACTERS_1']}]
    hand=['BAMBOO_2','BAMBOO_3','BAMBOO_4','CIRCLES_2','CIRCLES_3','CIRCLES_4','CHARACTERS_5','CHARACTERS_6','RED','RED','WEST']
    chosen=AIPlayer().choose_discard(hand,[],eggs)
    remaining=list(hand);remaining.remove(chosen)
    assert chosen=='WEST' and waiting_tiles(remaining,[],eggs)
