import {it,expect} from 'vitest';
import {circleLabel} from '../js/circle-label.js';
it.each([[0,'东'],[1,'南'],[2,'西'],[3,'北']])('advances wind with dealer %i, not hand number',(dealer_idx,wind)=>{
  expect(circleLabel({completed_circles:0,dealer_idx,round_number:50})).toBe(`第 1 圈 · ${wind}风场`);
  expect(circleLabel({completed_circles:1,dealer_idx,round_number:60})).toBe(`第 2 圈 · ${wind}风场`);
});
it('does not show a nonexistent next circle after match completion',()=>{
  expect(circleLabel({completed_circles:4,target_circles:4,dealer_idx:3,match_complete:true})).toBe('第 4 圈 · 北风场');
});
