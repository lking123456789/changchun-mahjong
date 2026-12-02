export function circleLabel(state) {
  const completed=Math.max(0,Number.isInteger(state.completed_circles)?state.completed_circles:0);
  const target=Number.isInteger(state.target_circles)&&state.target_circles>0?state.target_circles:null;
  const circle=state.match_complete&&target?target:completed+1;
  const dealer=Number.isInteger(state.dealer_idx)?state.dealer_idx:0;
  return `第 ${circle} 圈 · ${['东','南','西','北'][dealer%4]}风场`;
}
