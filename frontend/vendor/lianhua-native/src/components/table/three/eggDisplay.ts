export function eggDisplay(tiles:string[]) {
  const cells=tiles.slice(0,3).map(tile=>({tile,count:1}));
  for(const tile of tiles.slice(3)){
    const cell=cells.find(c=>c.tile===tile);
    if(cell)cell.count++;else cells.push({tile,count:1});
  }
  return cells;
}
