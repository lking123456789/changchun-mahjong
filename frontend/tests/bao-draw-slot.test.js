import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const context=vm.createContext({document:{addEventListener:vi.fn(),getElementById:()=>null},console,URLSearchParams,setTimeout,clearTimeout,window:{location:{protocol:'http:',host:'localhost',search:''}}});
vm.runInContext(readFileSync(new URL('../js/game.js',import.meta.url),'utf8'),context);
describe('bao uses rightmost drawn slot',()=>{
  it.each(['winning','ended'])('moves exactly one real mobao tile at %s',phase=>{
    const player={id:'me',hand:{tiles:['BAMBOO_3','CIRCLES_9','BAMBOO_3','CHARACTERS_8']}};
    const state={phase,current_turn:0,winner:'me',players:[player],win_type:'摸宝胡',winning_tile:'BAMBOO_3',pending_bao_win:{win_type:'摸宝胡',winning_tile:'BAMBOO_3'}};
    const before=JSON.stringify(player);const result=context.handDrawPresentation(player,0,state);
    expect(result.tiles.at(-1)).toBe('BAMBOO_3');expect(result.tiles).toHaveLength(4);
    expect(result.tiles.filter(t=>t==='BAMBOO_3')).toHaveLength(2);
    expect(result.virtual).toBe(false);expect(JSON.stringify(player)).toBe(before);
  });
  it.each(['winning','ended'])('adds tongbao display only at %s, including same face already held',phase=>{
    const player={id:'me',hand:{tiles:['RED','BAMBOO_2','RED']}};
    const state={phase,current_turn:0,winner:'me',players:[player],win_type:'通宝胡',winning_tile:'RED',pending_bao_win:{win_type:'通宝胡',winning_tile:'RED'}};
    const result=context.handDrawPresentation(player,0,state);
    expect(result.tiles.at(-1)).toBe('RED');expect(result.tiles).toHaveLength(4);
    expect(result.virtual).toBe(true);expect(player.hand.tiles).toHaveLength(3);
  });
  it('does not reveal another pending player treasure in a hand',()=>{
    const player={id:'me',hand:{tiles:['RED']}};
    const result=context.handDrawPresentation(player,0,{phase:'winning',current_turn:1,players:[player],pending_bao_win:{win_type:'通宝胡',winning_tile:'WHITE'}});
    expect(result.tiles).toEqual(['RED']);expect(result.drawn).toBeFalsy();
  });
});
