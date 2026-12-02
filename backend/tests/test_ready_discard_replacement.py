import pytest
from game.game_state import GameState

@pytest.mark.parametrize('kind,held,discard,chosen',[
 ('pung',['RED','RED'],'RED',[]),
 ('chow',['BAMBOO_2','BAMBOO_3'],'BAMBOO_1',['BAMBOO_2','BAMBOO_3']),
 ('kong',['RED']*3,'RED',[]),
])
def test_taken_ready_discard_marks_next_discard(kind,held,discard,chosen):
    game=GameState('synthetic',list('abcd'))
    declarer=game.players[0];declarer.declared_ready=True;declarer.ready_discard_index=0
    declarer.ready_discard_pending=False
    game.discards[0]=[discard];game.last_discard=discard;game.last_discard_player=0
    game.players[1].hand=held+['CIRCLES_3']*2
    game.phase='claiming';game._best_claim={'player_idx':1,'type':kind,'tiles':chosen}
    game._resolve_claims()
    assert declarer.ready_discard_index is None and declarer.ready_discard_pending
    game.phase='discarding';game.current_turn=0;game.final_round=False
    declarer.hand=['CIRCLES_9'];game.last_drawn_tile='CIRCLES_9'
    game.discard_tile(0,'CIRCLES_9')
    assert declarer.ready_discard_index==0 and not declarer.ready_discard_pending
