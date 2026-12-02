import {it,expect} from 'vitest';
import {eggDisplay} from '../vendor/lianhua-native/src/components/table/three/eggDisplay';
it('merges repeated supplements, retaining actual quantities',()=>{
 const tiles=['east','south','west','east','east','north','north'];
 const cells=eggDisplay(tiles);
 expect(cells).toEqual([{tile:'east',count:3},{tile:'south',count:1},{tile:'west',count:1},{tile:'north',count:2}]);
 expect(cells.reduce((n,c)=>n+c.count,0)).toBe(tiles.length);
});
it('preserves the three initial wildcard tiles',()=>{
 expect(eggDisplay(['s1','s1','s1','east','east'])).toEqual([{tile:'s1',count:1},{tile:'s1',count:1},{tile:'s1',count:1},{tile:'east',count:2}]);
});
