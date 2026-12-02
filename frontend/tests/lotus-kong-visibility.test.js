import {describe,it,expect} from 'vitest';
import {hideKongFace} from '../vendor/lianhua-native/src/components/table/three/changchunKongVisibility';
describe('Changchun concealed kong rendering',()=>{
  it.each([1,2,3])('hides all four tiles from opponent seat %i',seat=>{
    expect(Array.from({length:4},()=>hideKongFace({type:'angang'},seat))).toEqual([true,true,true,true]);
  });
  it('shows the owner all four faces',()=>expect(hideKongFace({type:'angang'},0)).toBe(false));
  it('never invents faces for masked server tiles',()=>expect(hideKongFace({type:'gang',concealed:true},0)).toBe(true));
  it('shows all faces after settlement reveals them',()=>expect(hideKongFace({type:'gang',concealed:false},2)).toBe(false));
});
