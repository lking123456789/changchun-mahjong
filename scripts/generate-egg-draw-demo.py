"""Synthetic full-process engine replay; no live rooms or scores are read."""
import sys,json,random
from pathlib import Path
from collections import Counter
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from game.game_state import GameState
from game.tiles import build_deck,is_flower_tile
from game.settlement import build_settlement
ids=['demo_me','demo_right','demo_top','demo_left']
names=['我（三碰一蛋）','下家（只有蛋）','对家（只有蛋）','上家（只有蛋）']
plans=[('wind',['EAST','SOUTH','WEST']),('dragon',['RED','GREEN','WHITE']),('one',['BAMBOO_1','CIRCLES_1','CHARACTERS_1']),('nine',['BAMBOO_9','CIRCLES_9','CHARACTERS_9'])]
pung_tiles=['BAMBOO_2','CIRCLES_5','CHARACTERS_8']
for attempt in range(200):
    rng=random.Random(1729+attempt)
    deck=[t for t in build_deck() if not is_flower_tile(t)];rng.shuffle(deck)
    def reserve(tiles):
        for t in tiles:deck.remove(t)
        return list(tiles)
    hands=[reserve(tiles) for _,tiles in plans]
    hands[0]+=reserve([t for t in pung_tiles for _ in range(2)])
    for i,t in enumerate(pung_tiles,1):hands[i]+=reserve([t])
    for i,hand in enumerate(hands):
        while len(hand)<(14 if i==0 else 13):hand.append(deck.pop())
    game=GameState('demo-eggs-draw',ids);game.wall=[t for hand in hands for t in hand]+deck;game.deal_initial_tiles()
    frames=[];events=[];discard_actions=[0]*4;claimed_from=[0]*4
    def record(action,seat=None,tile=None):
        physical=game.wall+[t for pile in game.discards for t in pile]+game.treasure.revealed_tiles
        for p in game.players:physical+=p.hand+[t for m in p.melds for t in m]+[t for egg in p.eggs for t in egg['tiles']]
        assert len(physical)==136 and set(Counter(physical).values())=={4}
        s=game.to_dict(0)
        for i,p in enumerate(s['players']):p['display_name']=names[i]
        s.update(round_number=1,completed_circles=0,target_circles=1,host_id=ids[0],available_actions=[],cumulative_scores=dict.fromkeys(ids,0),side_payments=dict(game.kong_chip_transfers))
        frames.append(s);events.append({'action':action,'seat':seat,'tile':tile,'wall':len(game.wall),'river_counts':list(map(len,game.discards))})
    record('发牌')
    for step in range(600):
        if game.phase=='ended':break
        if game.phase=='claiming':
            if 0 in game._pending_claims and len(game.players[0].melds)<3 and 'pung' in game.get_available_actions(0):
                source=game.last_discard_player;tile=game.last_discard;game.claim_pung(0);claimed_from[source]+=1
                for seat in list(game._pending_claims):
                    if game.phase=='claiming':game.skip_claim(seat)
                record('碰',0,tile)
            else:
                for seat in list(game._pending_claims):
                    if game.phase=='claiming':game.skip_claim(seat)
                record('其余玩家过')
            continue
        seat=game.current_turn;p=game.players[seat]
        if not p.eggs:
            kind,tiles=plans[seat]
            if any(o['kind']==kind and Counter(o['tiles'])==Counter(tiles) for o in game.egg_options(seat)):
                game.lay_egg(seat,kind,tiles);record('下蛋',seat);game.finish_eggs(seat)
        if game.phase=='drawing':
            tile=game.draw_tile(seat);record('摸牌',seat,tile);continue
        if game.phase=='discarding':
            needed=[t for t in pung_tiles if game.players[0].hand.count(t)>=2 and len(game.players[0].melds)<3]
            choices=([t for t in p.hand if t not in needed or p.hand.count(t)>2] if seat==0 else [t for t in p.hand if t in needed]) or p.hand
            tile=rng.choice(choices);game.discard_tile(seat,tile);discard_actions[seat]+=1;record('出牌',seat,tile)
    if game.phase!='ended' or game.winner or len(game.wall)!=12:continue
    if not all(len(p.eggs)==1 for p in game.players) or len(game.players[0].melds)!=3:continue
    assert all(not p.melds for p in game.players[1:])
    counts=list(map(len,game.discards))
    assert counts==[discard_actions[i]-claimed_from[i] for i in range(4)]
    metadata={'seed':1729+attempt,'actions':len(events),'discard_actions':discard_actions,'claimed_from':claimed_from,'river_counts':counts,'most_discards':max(counts),'rows':[(n+5)//6 if n<=18 else 3+(n-18+9)//10 for n in counts]}
    msg={'winner_id':None,'winner_idx':None,'win_type':'流局','winning_tile':None,'round_number':1,'han_total':0,'han_breakdown':[],'chip_changes':dict(game.kong_chip_transfers),'cumulative_scores':dict(game.kong_chip_transfers),'settlement':build_settlement(game,game.kong_chip_transfers)}
    target=Path(__file__).resolve().parents[1]/'frontend/fixtures/egg-draw-demo.json'
    target.write_text(json.dumps({'synthetic':True,'full_process':True,'metadata':metadata,'frames':frames,'events':events,'result':msg},ensure_ascii=False),encoding='utf8')
    print(json.dumps(metadata,ensure_ascii=False));break
else:raise RuntimeError('No matching legal full-process game found')
