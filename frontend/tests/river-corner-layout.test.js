import {it,expect} from 'vitest';
import {discardTileLayout} from '../vendor/lianhua-native/src/game/core/presentation/tableLayout';
it('keeps 24 discards within three-row depth for every seat',()=>{
  for(let s=0;s<4;s++){
    const p=discardTileLayout(s,17),q=discardTileLayout(s,23);
    expect(s%2?q.x:q.z).toBe(s%2?p.x:p.z);
  }
});
it('four full rivers occupy distinct tile footprints',()=>{
  const all=Array.from({length:4},(_,seat)=>Array.from({length:24},(_,index)=>({seat,...discardTileLayout(seat,index)}))).flat();
  for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++){
    const a=all[i],b=all[j];if(a.seat===b.seat)continue;
    const aw=a.seat%2?.94:.68,az=a.seat%2?.68:.94,bw=b.seat%2?.94:.68,bz=b.seat%2?.68:.94;
    expect(Math.abs(a.x-b.x)>=(aw+bw)/2||Math.abs(a.z-b.z)>=(az+bz)/2).toBe(true);
  }
});
