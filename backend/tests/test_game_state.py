"""Changchun state regressions through public game actions."""
from collections import Counter
import pytest
from game.game_state import GameState, PlayerState
from game.changchun import win_payments


def game():
    g = GameState('r', ['a','b','c','d'])
    g.wall = ['CIRCLES_8'] * 40
    g.phase = 'discarding'
    g.current_turn = 0
    for p in g.players:
        p.hand = ['BAMBOO_2', 'CHARACTERS_5', 'CIRCLES_8']
    return g


def winhand():
    return ['BAMBOO_1']*3 + ['CIRCLES_2','CIRCLES_3','CIRCLES_4'] + ['CHARACTERS_5','CHARACTERS_6','CHARACTERS_7'] + ['BAMBOO_7','BAMBOO_8','BAMBOO_9'] + ['RED']*2


def resolve(g):
    for i in list(g._pending_claims):
        if g.phase == 'claiming' and i not in g._skipped_claims:
            g.skip_claim(i)


def test_initial_deal_and_conservation():
    g = GameState('r', list('abcd'), dealer_idx=2)
    original = Counter(g.wall)
    g.deal_initial_tiles()
    assert [len(p.hand) for p in g.players] == [13,13,14,13]
    assert len(g.wall) == 83
    assert Counter(g.wall) + sum((Counter(p.hand) for p in g.players), Counter()) == original
    assert g.players[2].egg_opportunity.can_lay('discarding', True)


def test_normal_first_turn_egg_no_replacement_and_money():
    g = game(); p = g.players[0]
    p.hand = ['RED','GREEN','WHITE','CIRCLES_2']
    p.egg_opportunity.drawn()
    before = len(g.wall)
    assert g.egg_options(0)
    g.lay_egg(0,'dragon',['RED','GREEN','WHITE'])
    assert p.hand == ['CIRCLES_2'] and len(g.wall) == before
    assert g.kong_chip_transfers == {'a':3,'b':-1,'c':-1,'d':-1}
    g.discard_tile(0,'CIRCLES_2'); resolve(g)
    g.current_turn=0; g.phase='discarding'
    p.hand=['RED','GREEN','WHITE']
    with pytest.raises(ValueError): g.lay_egg(0,'dragon',p.hand[:])


def test_pung_skipped_player_gets_predraw_window():
    g=game();g.players[0].hand=['EAST'];g.players[2].hand=['EAST','EAST','BAMBOO_3']
    g.players[1].hand=['RED','GREEN','WHITE']
    g.discard_tile(0,'EAST');g.claim_pung(2);resolve(g)
    assert g.players[1].egg_opportunity.skipped
    g.current_turn=1;g.phase='drawing'
    assert g.egg_options(1)
    with pytest.raises(ValueError):g.draw_tile(1)
    g.finish_eggs(1);g.draw_tile(1)
    assert not g.egg_options(1)


@pytest.mark.parametrize('tile,concealed,amount',[('EAST',True,2),('RED',True,4),('EAST',False,1),('WHITE',False,2)])
def test_kong_rates_and_hidden_faces(tile,concealed,amount):
    g=game()
    if concealed:
        g.players[0].hand=[tile]*4+['CIRCLES_2']
        g.last_drawn_tile=tile;g.claim_kong(0,tile)
        assert g.to_dict(1)['players'][0]['melds']==[[None]*4]
        assert g.to_dict(0)['players'][0]['melds']==[[tile]*4]
        g.phase='ended'
        assert g.to_dict(1)['players'][0]['melds']==[[tile]*4]
    else:
        g.players[0].hand=[tile];g.players[1].hand=[tile]*3+['BAMBOO_2']
        g.discard_tile(0,tile);g.claim_kong(1,tile);resolve(g)
    winner='a' if concealed else 'b'
    assert g.kong_chip_transfers[winner]==3*amount
    assert sum(g.kong_chip_transfers.values())==0


def test_supplement_can_be_pung_not_chow_and_no_payment():
    g=game();g.players[0].eggs=[{'kind':'one','tiles':['BAMBOO_1','CIRCLES_1','CHARACTERS_1']}]
    g.players[0].hand=['BAMBOO_1','RED'];g.last_drawn_tile='BAMBOO_1'
    g.players[1].hand=['BAMBOO_2','BAMBOO_3','BAMBOO_1','BAMBOO_1','GREEN']
    g.supplement_egg(0,0)
    assert 'pung' in g.get_available_actions(1)
    assert 'chow' not in g.get_available_actions(1)
    with pytest.raises(ValueError):g.claim_chow(1,['BAMBOO_2','BAMBOO_3'])
    g.claim_pung(1);resolve(g)
    assert g.current_turn==1 and g.phase=='discarding'
    assert len(g.players[0].eggs[0]['tiles'])==3
    assert not g.kong_chip_transfers


def test_supplement_passed_draws_tail_and_adds_one():
    g=game();g.players[0].eggs=[{'kind':'wind','tiles':['EAST','SOUTH','WEST']}]
    g.players[0].hand=['NORTH','RED'];g.last_drawn_tile='NORTH';g.wall[-1]='GREEN'
    g.supplement_egg(0,0);assert not g.kong_chip_transfers
    resolve(g)
    assert g.players[0].eggs[0]['tiles'][-1]=='NORTH'
    assert g.last_drawn_tile=='GREEN'
    assert g.kong_chip_transfers['a']==3


def test_rob_supplement_and_added_kong_do_not_charge():
    for kind in ('egg','kong'):
        g=game();g.players[1].hand=winhand()[:-1]
        g.players[0].hand=['RED','CIRCLES_2'];g.last_drawn_tile='RED'
        if kind=='egg':
            g.players[0].eggs=[{'kind':'dragon','tiles':['RED','GREEN','WHITE']}]
            g.supplement_egg(0,0)
        else:
            g.players[0].melds=[['RED']*3]
            g.claim_kong(0,'RED')
        g.declare_win(1);resolve(g)
        assert g.winner=='b' and g.win_discarder_idx==0
        assert not g.kong_chip_transfers
        if kind=='kong':assert len(g.players[0].melds[0])==3


def test_ready_lock_and_treasure_visibility():
    g = game()
    g.phase = 'drawing'
    g.players[0].hand = winhand()[:-1]
    g.wall[-1] = 'GREEN'
    before_hand = list(g.players[0].hand)
    before_wall = len(g.wall)
    assert g.can_declare_ready(0)
    assert g.get_available_actions(0) == ['ready', 'draw']
    g.declare_ready(0)
    assert g.players[0].declared_ready
    assert g.players[0].hand == before_hand
    assert not g.discards[0]
    assert len(g.wall) == before_wall - 1  # only the treasure indicator was taken
    assert g.phase == 'drawing'
    assert g.to_dict(0)['treasure']['active_tile'] == 'GREEN'
    assert g.to_dict(1)['treasure']['active_tile'] is None
    g.draw_tile(0)
    with pytest.raises(ValueError):
        g.discard_tile(0, 'CHARACTERS_5')
    g.discard_tile(0, g.last_drawn_tile)
    assert g.players[0].ready_discard_index == 0
    assert not g.players[0].ready_discard_pending


def test_tongbao_declaration_waits_for_confirmation_before_ordinary_draw():
    g = game()
    g.phase = 'drawing'
    g.players[0].hand = winhand()[:-1]
    g.wall[-1] = 'RED'
    before_hand = list(g.players[0].hand)
    before_wall = list(g.wall)
    g.declare_ready(0)
    assert g.phase == 'winning' and g.winner is None
    assert g.get_available_actions(0) == ['win']
    g.declare_win(0)
    assert g.phase == 'ended'
    assert g.winner == 'a' and g.win_type == '通宝胡'
    assert g.han_total == 32
    assert g.players[0].hand == before_hand
    assert g.wall == before_wall[:-1]
    assert g.scoring_hand == before_hand + ['RED']
    assert not g.discards[0]


def test_draw_bao_and_delayed_tongbao():
    g=game();p=g.players[0];p.declared_ready=True;p.hand=winhand()[:-1]
    g.phase='drawing';g.treasure.tile='CIRCLES_8';g.treasure.revealed_tiles=['CIRCLES_8']
    g.draw_tile(0)
    assert g.phase == 'winning' and g.winner is None
    g.declare_win(0)
    assert g.win_type=='摸宝胡' and g.han_total==16
    h=game();h.players[1].declared_ready=True;h.players[1].hand=winhand()[:-1]
    h.treasure.tile='RED';h.treasure.revealed_tiles=['RED']
    assert h.winner is None
    h.current_turn=1;h.phase='drawing';before=len(h.wall);h.draw_tile(1)
    assert h.phase == 'winning' and h.winner is None
    h.declare_win(1)
    assert h.win_type=='通宝胡' and len(h.wall)==before


def test_reroll_old_public_new_private_counts_wall():
    g=game();g.treasure.tile='RED';g.treasure.revealed_tiles=['RED'];g.wall[-1]='WHITE'
    g.discards[1]=['RED']*3;total=g.remaining_tiles();g._refresh_treasure()
    assert g.remaining_tiles()==total
    assert g.to_dict(0)['treasure']['expired_tiles']==['RED']
    assert g.to_dict(0)['treasure']['active_tile'] is None
    g.players[0].declared_ready=True
    assert g.to_dict(0)['treasure']['active_tile']=='WHITE'


def test_final_four_draws_no_discards_and_twelve_including_treasure():
    g=game();g.phase='drawing';g.wall=['BAMBOO_8']*15;g.treasure.tile='WHITE';g.treasure.revealed_tiles=['WHITE']
    for n in range(4):
        before=len(g.players[n].hand);g.draw_tile(n)
        assert len(g.players[n].hand)==before+1
        assert not any(g.discards)
    assert g.phase=='ended' and g.remaining_tiles()==12 and g.winner is None


def test_last_draw_can_win_before_flow():
    g=game();g.phase='drawing';g.players[0].hand=winhand()[:-1]
    g.wall=['RED']+['CIRCLES_7']*12
    g.draw_tile(0)
    assert g.winner=='a' and g.remaining_tiles()==12


def test_four_same_first_winds_pays_once_and_continues():
    g=game()
    for i in range(4):
        g.current_turn=i;g.phase='discarding';g.players[i].hand=['EAST']
        g.discard_tile(i,'EAST');resolve(g)
    assert g.four_winds_paid and g.phase=='drawing'
    assert g.kong_chip_transfers=={'a':-3,'b':1,'c':1,'d':1}
    g.current_turn=0;g.phase='discarding';g.players[0].hand=['EAST'];g.discard_tile(0,'EAST')
    assert g.kong_chip_transfers['a']==-3


@pytest.mark.parametrize('winner,discarder,total',[(1,2,5),(1,0,6),(0,1,8)])
def test_unready_discarder_covers_all(winner,discarder,total):
    delta=win_payments(winner,0,8,discarder,False)
    assert delta[winner]==total*8 and delta[discarder]==-total*8
    assert sum(delta)==0


def test_multiple_win_priority_is_seat_order_not_response_order():
    g=game();g.players[0].hand=['RED']
    g.players[1].hand=winhand()[:-1];g.players[2].hand=winhand()[:-1]
    g.discard_tile(0,'RED');g.declare_win(2);g.declare_win(1);resolve(g)
    assert g.winner=='b'


def test_repeated_claim_and_invalid_egg_cannot_mutate():
    g=game();g.players[0].hand=['EAST'];g.players[1].hand=['EAST']*2
    g.discard_tile(0,'EAST');g.claim_pung(1)
    with pytest.raises(ValueError):g.claim_pung(1)
    resolve(g)
    before=g.players[1].hand[:]
    with pytest.raises(ValueError):g.lay_egg(1,'wild',['BAMBOO_1']*3)
    assert g.players[1].hand==before


@pytest.mark.parametrize('player_count', [3, 4])
def test_random_games_conserve_all_136_physical_tiles(player_count):
    import random
    from game.ai_player import AIPlayer
    ai = AIPlayer()
    for seed in range(12):
        random.seed(seed)
        g = GameState('random', list('abcd')[:player_count], dealer_idx=seed % player_count)
        original = Counter(g.wall)
        g.deal_initial_tiles()
        for step in range(600):
            physical = Counter(g.wall) + Counter(g.treasure.revealed_tiles)
            for p in g.players:
                physical.update(p.hand)
                for meld in p.melds: physical.update(meld)
                for egg in p.eggs: physical.update(egg['tiles'])
            for pile in g.discards: physical.update(pile)
            if g._pending_extension: physical.update([g._pending_extension['tile']])
            assert physical == original, (seed, step, g.phase)
            assert sum(g.kong_chip_transfers.values()) == 0
            if g.phase == 'ended': break
            if g.phase == 'claiming':
                idx = next(i for i in g._pending_claims if i not in g._skipped_claims)
                actions = g.get_available_actions(idx)
                if 'win' in actions: g.declare_win(idx)
                elif 'pung' in actions: g.claim_pung(idx)
                elif 'kong' in actions: g.claim_kong(idx, g.last_discard)
                else: g.skip_claim(idx)
                continue
            idx = g.current_turn
            p = g.players[idx]
            actions = g.get_available_actions(idx)
            if 'win' in actions: g.declare_win(idx)
            elif 'lay_egg' in actions:
                o=g.egg_options(idx)[0];g.lay_egg(idx,o['kind'],o['tiles'])
            elif 'ready' in actions: g.declare_ready(idx)
            elif g.phase == 'drawing': g.draw_tile(idx)
            elif 'supplement_egg' in actions:
                option=g.supplement_options(idx)[0];g.supplement_egg(idx,option['egg_index'],option['tile'])
            elif 'kong' in actions: g.claim_kong(idx,g.kong_options(idx)[0])
            else: g.discard_tile(idx,g.last_drawn_tile if p.declared_ready else ai.choose_discard(p.hand,p.melds))
        else: raise AssertionError('Game did not finish')


class TestPlayerState:
    def test_hand_without_bonus(self):
        ps = PlayerState(id="test")
        ps.hand = ["BAMBOO_1", "FLOWER_1", "EAST", "SEASON_2"]
        result = ps.hand_without_bonus()
        assert result == ["BAMBOO_1", "EAST"]

    def test_full_tile_count(self):
        ps = PlayerState(id="test")
        ps.hand = ["BAMBOO_1", "BAMBOO_2", "BAMBOO_3"]
        assert ps.full_tile_count() == 3

    def test_effective_tile_count_excludes_bonus(self):
        ps = PlayerState(id="test")
        ps.hand = ["BAMBOO_1", "FLOWER_1", "EAST"]
        assert ps.effective_tile_count() == 2



@pytest.mark.parametrize('count', [0, 1, 2, 5])
def test_constructor_requires_three_or_four_seats(count):
    with pytest.raises(ValueError):
        GameState('invalid', [str(i) for i in range(count)])


@pytest.mark.parametrize('dealer', [-1, 4])
def test_constructor_requires_valid_dealer(dealer):
    with pytest.raises(ValueError):
        GameState('invalid', list('abcd'), dealer_idx=dealer)


def test_initial_state_uses_136_playable_tiles():
    from game.tiles import build_deck, is_flower_tile
    g = GameState('initial', list('abcd'), dealer_idx=3)
    assert g.phase == 'drawing'
    assert g.current_turn == 3
    assert g.winner is None
    assert len(g.wall) == 136
    expected = Counter(tile for tile in build_deck() if not is_flower_tile(tile))
    assert Counter(g.wall) == expected
    assert not any(is_flower_tile(tile) for tile in g.wall)


@pytest.mark.parametrize('action', [
    lambda g: g.draw_tile(0),
    lambda g: g.discard_tile(1, g.players[1].hand[0]),
    lambda g: g.discard_tile(0, 'NOT_A_TILE'),
    lambda g: g.claim_pung(1),
    lambda g: g.claim_chow(1, ['BAMBOO_2', 'BAMBOO_3']),
    lambda g: g.claim_kong(0, 'NOT_A_TILE'),
])
def test_invalid_actions_preserve_dealt_state(action):
    g = GameState('invalid', list('abcd'))
    g.deal_initial_tiles()
    hands = [p.hand[:] for p in g.players]
    wall = g.wall[:]
    with pytest.raises(ValueError):
        action(g)
    assert [p.hand for p in g.players] == hands
    assert g.wall == wall
    assert g.phase == 'discarding'
    assert not g.kong_chip_transfers


def test_draw_requires_current_player():
    g = GameState('draw', list('abcd'))
    with pytest.raises(ValueError):
        g.draw_tile(1)
    assert g.current_turn == 0
    assert len(g.wall) == 136


def test_player_and_spectator_views_protect_active_hands():
    g = GameState('private', list('abcd'))
    g.deal_initial_tiles()
    for viewer in (0, 1, 2, 3, None):
        state = g.to_dict(viewer)
        assert {'room_id', 'phase', 'current_turn', 'wall_remaining', 'discards',
                'players', 'winner', 'available_actions'} <= state.keys()
        for idx, player in enumerate(state['players']):
            if viewer == idx:
                assert player['hand']['tiles'] == g.players[idx].hand
                assert player['hand']['hidden'] is False
            else:
                assert player['hand']['hidden'] is True
                assert 'tiles' not in player['hand']
    g.phase = 'ended'
    assert all(p['hand']['hidden'] for p in g.to_dict(None)['players'])
    g.winner = 'b'
    assert [p['hand']['hidden'] for p in g.to_dict(None)['players']] == [True, False, True, True]


def test_ended_game_has_no_actions():
    g = game()
    g.phase = 'ended'
    assert all(g.get_available_actions(i) == [] for i in range(4))


def test_ready_discard_marker_and_claimed_duplicate_order():
    g = GameState('ready-marker', list('abcd'))
    g.wall = ['GREEN'] * 30
    g.phase = 'drawing'
    g.current_turn = 0
    g.players[0].hand = (['BAMBOO_1'] * 3 + ['CIRCLES_2','CIRCLES_3','CIRCLES_4']
        + ['CHARACTERS_5','CHARACTERS_6','CHARACTERS_7'] + ['BAMBOO_7','BAMBOO_8','BAMBOO_9'] + ['RED'])
    g.wall[0] = 'WEST'
    g.discards[0] = ['WEST','EAST']
    g.players[1].hand = ['WEST','WEST','CIRCLES_8']
    g.declare_ready(0)
    assert g.players[0].ready_discard_index is None
    g.draw_tile(0)
    g.discard_tile(0, 'WEST')
    assert g.players[0].ready_discard_index == 2
    assert g.to_dict(1)['players'][0]['ready_discard_index'] == 2
    g.claim_pung(1)
    for idx in (2,3):
        if g.phase == 'claiming': g.skip_claim(idx)
    assert g.discards[0] == ['WEST','EAST']
    assert g.players[0].ready_discard_index is None
    assert g.players[0].declared_ready


def test_decline_ready_draws_one_tile_and_keeps_turn():
    g = game()
    g.phase = 'drawing'
    g.players[0].hand = winhand()[:-1]
    before = list(g.wall)
    g.draw_tile(0)
    assert not g.players[0].declared_ready
    assert g.treasure.tile is None
    assert g.current_turn == 0 and g.phase == 'discarding'
    assert g.wall == before[1:]
    assert len(g.players[0].hand) == 14
    assert 'ready' not in g.get_available_actions(0)


def test_ready_rejects_after_draw_wrong_seat_and_nonwaiting_hand():
    g = game()
    g.players[0].hand = winhand()
    original = list(g.wall)
    with pytest.raises(ValueError): g.declare_ready(0)
    g.phase = 'drawing'
    g.players[0].hand = winhand()[:-1]
    with pytest.raises(ValueError): g.declare_ready(1)
    g.players[0].hand = ['BAMBOO_2'] * 13
    with pytest.raises(ValueError): g.declare_ready(0)
    assert not any(player.declared_ready for player in g.players)
    assert g.wall == original and not g.treasure.revealed_tiles


def test_later_ready_uses_shared_treasure_without_revealing_another():
    g = game()
    g.phase = 'drawing'
    g.current_turn = 2
    g.players[2].hand = winhand()[:-1]
    g.treasure.tile = 'GREEN'
    g.treasure.revealed_tiles = ['WHITE', 'GREEN']
    original = list(g.wall)
    g.declare_ready(2)
    assert g.wall == original
    assert g.treasure.revealed_tiles == ['WHITE', 'GREEN']
    assert g.current_turn == 2 and g.phase == 'drawing'
    with pytest.raises(ValueError): g.declare_ready(2)
    assert g.wall == original


def test_predraw_egg_choice_precedes_ready_choice():
    g = game()
    g.phase = 'drawing'
    p = g.players[0]
    p.egg_opportunity.skipped_by_pung()
    p.hand = ['EAST','SOUTH','WEST','BAMBOO_1','BAMBOO_2','BAMBOO_3',
              'CIRCLES_2','CIRCLES_3','CIRCLES_4','CHARACTERS_5','CHARACTERS_6','CHARACTERS_7','RED']
    assert g.get_available_actions(0) == ['lay_egg','finish_eggs']
    with pytest.raises(ValueError): g.declare_ready(0)
    g.lay_egg(0, 'wind', ['EAST','SOUTH','WEST'])
    assert g.get_available_actions(0) == ['ready','draw']
    assert len(p.hand) == 10
