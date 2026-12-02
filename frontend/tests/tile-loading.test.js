import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../js/game.js',import.meta.url),'utf8');
function setup() {
  function node(tag) {
    const classes=new Set();
    return {tag,children:[],style:{},dataset:{},title:'',textContent:'',
      classList:{add:(...values)=>values.forEach(value=>classes.add(value)),contains:value=>classes.has(value)},
      addEventListener:vi.fn(),appendChild(child){this.children.push(child);return child;},
      set innerHTML(value){this.children=[];},get innerHTML(){return '';}};
  }
  const context=vm.createContext({window:{location:{protocol:'http:',host:'local',search:''}},document:{createElement:node,addEventListener:vi.fn()},URLSearchParams,setTimeout,clearTimeout,console});
  vm.runInContext(source,context);
  return {make:(tile,options={})=>{context.tile=tile;context.options=options;return vm.runInContext('makeTileEl(tile,options)',context);},update:(el,tile)=>{context.el=el;context.tile=tile;vm.runInContext('setTileFace(el,tile)',context);}};
}
describe('readable tile faces while images load',()=>{
 it.each([['BAMBOO_3','三条'],['CIRCLES_3','三筒'],['CHARACTERS_3','三万'],['WHITE','白板'],['RED','中']])('identifies %s before SVG download completes', (tile,label)=>{
  const el=setup().make(tile);expect(el.children[0].textContent).toBe(label);expect(el.children[1].style.visibility).toBe('hidden');expect(el.title).toBe(label);expect(el.dataset.tile).toBe(tile);
 });
 it('keeps the text until successful decoding, then switches to the SVG',async()=>{
  const el=setup().make('BAMBOO_3');const [text,image]=el.children;let finish;
  image.decode=()=>new Promise(resolve=>{finish=resolve;});const loading=image.onload();
  expect(text.style.display).not.toBe('none');expect(image.style.visibility).toBe('hidden');
  finish();await loading;expect(text.style.display).toBe('none');expect(image.style.visibility).toBe('visible');
 });
 it('retains a complete face after an image fetch or decode failure',async()=>{
  const el=setup().make('CIRCLES_7');const [text,image]=el.children;
  image.onerror();expect(text.textContent).toBe('七筒');expect(text.style.display).not.toBe('none');expect(image.style.display).toBe('none');
  image.decode=async()=>{throw Error('bad SVG');};await image.onload();expect(text.style.display).not.toBe('none');
 });
 it('ignores late callbacks from the previous discard and displays the new tile identity',async()=>{
  const env=setup(),el=env.make('BAMBOO_1');const oldImage=el.children[1];let finish;
  oldImage.decode=()=>new Promise(resolve=>{finish=resolve;});const oldLoad=oldImage.onload();
  env.update(el,'CIRCLES_9');const [text,newImage]=el.children;finish();await oldLoad;oldImage.onerror();
  expect(el.title).toBe('九筒');expect(text.textContent).toBe('九筒');expect(text.style.display).not.toBe('none');expect(newImage.style.visibility).toBe('hidden');
  newImage.onerror();expect(text.textContent).toBe('九筒');
 });
 it('does not insert a face or request an image for a concealed tile',()=>{
  const el=setup().make('RED',{faceDown:true});expect(el.children).toHaveLength(0);expect(el.classList.contains('tile-back')).toBe(true);expect(el.dataset.tile).toBeUndefined();
 });
 it('retries the alternate asset and restores an image hidden by the first failure',async()=>{
  const el=setup().make('CHARACTERS_7');const [text,image]=el.children;
  expect(image.src).toContain('/7m.png');image.onerror();expect(image.src).toContain('CHARACTERS_7.svg');
  image.decode=async()=>{};await image.onload();
  expect(image.style.display).toBe('');expect(image.style.visibility).toBe('visible');expect(text.style.display).toBe('none');
 });
 it('accepts an already decoded image when decode rejects transiently',async()=>{
  const el=setup().make('RED');const [text,image]=el.children;
  image.naturalWidth=128;image.decode=async()=>{throw Error('interrupted decode');};await image.onload();
  expect(image.style.visibility).toBe('visible');expect(text.style.display).toBe('none');
 });
});
