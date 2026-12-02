import {build} from 'esbuild';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {parse,compileScript} from '@vue/compiler-sfc';
const vue={name:'vue-sfc',setup(build){build.onLoad({filter:/\.vue$/},async ({path})=>{
  const {descriptor}=parse(await readFile(path,'utf8'),{filename:path});
  const result=compileScript(descriptor,{id:'lotus-'+path.split(/[\\/]/).at(-1),inlineTemplate:true,fs:{fileExists:existsSync,readFile:p=>readFileSync(p,'utf8')}});
  return {contents:result.content,loader:'ts',resolveDir:dirname(path)};
});}};
await build({entryPoints:['frontend/js/lotus-native-entry.js'],bundle:true,format:'esm',minify:true,plugins:[vue],
  define:{'import.meta.env.BASE_URL':'"/lotus/"','import.meta.env.DEV':'false','process.env.NODE_ENV':'"production"',__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},outfile:'frontend/js/lotus-native.bundle.js'});
const css=await readFile('frontend/vendor/lianhua-native/src/style.css','utf8');
await writeFile('frontend/css/lotus-original.css',`/* Original Lotus frontend styles, scoped to its native mount. */\n@scope (#lotus-native) {\n${css}\n}`);
