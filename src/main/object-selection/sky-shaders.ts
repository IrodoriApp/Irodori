// Match sharp's 8-bit composite over black for the guide and native foliage colors.
export const skyRgb = `
fn skyRgb(pixel:u32)->vec3f {
 let rgb=vec3u(pixel&255u,(pixel>>8u)&255u,(pixel>>16u)&255u);
 return vec3f(rgb*(pixel>>24u)/255u)/255.;
}
`

// Project scores back through the unpadded part of the 640² input. Interpolate
// before choosing labels so that a narrow opening can survive the reduction.
export const projectSky = `
struct Params { width:u32, height:u32, unused:u32, pad:u32 }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<storage,read> scores:array<f32>;
@group(0) @binding(2) var<storage,read_write> output:array<f32>;
@compute @workgroup_size(8,8) fn projectSky(@builtin(global_invocation_id) id:vec3u){
 let pos=max((vec2f(id.xy)+.5)*vec2f(f32(p.width),f32(p.height))/512.-.5,vec2f(0.));
 let lo=vec2u(pos); let hi=min(lo+1u,vec2u(159u));let f=fract(pos);
 var best=0.; var label=0u;var sky=0.;
 for(var c=0u;c<133u;c++){
   let start=c*160u*160u;
   let top=mix(scores[start+lo.y*160u+lo.x],scores[start+lo.y*160u+hi.x],f.x);
   let bottom=mix(scores[start+hi.y*160u+lo.x],scores[start+hi.y*160u+hi.x],f.x);
   let score=mix(top,bottom,f.y);
   if(c==119u){sky=score;}
   if(score>best){best=score;label=c;}
 }
 let k=(id.y*128u+id.x)*3u;
 output[k]=sky;output[k+1u]=best;output[k+2u]=f32(label);
}
`

// Run inside the final guided reconstruction. Restrict changes to tree regions
// and preserve guided coverage in clipped light where hue becomes unreliable.
export const foliageShader = `
struct SkyColors { count:u32, palette:array<vec4f,16> }
@group(0) @binding(4) var<storage,read> region:array<f32>;
@group(0) @binding(5) var<uniform> sky:SkyColors;
fn foliage(rgb:vec3f,prior:f32,lo:vec2u,hi:vec2u,f:vec2f)->f32{
 let top=mix(region[lo.y*p.edge+lo.x],region[lo.y*p.edge+hi.x],f.x);
 let bottom=mix(region[hi.y*p.edge+lo.x],region[hi.y*p.edge+hi.x],f.x);
 let weight=mix(top,bottom,f.y);
 if(weight<=0.||sky.count==0u){return prior;}
 var distance2=4.;
 for(var i=0u;i<sky.count;i++){
  let delta=rgb-sky.palette[i].rgb;
  distance2=min(distance2,dot(delta,delta));
 }
 let d=sqrt(distance2);
 let color=1.-smoothstep(.055,.29,d);
 let keep=1.-smoothstep(.16,.36,d);
 let clipped=smoothstep(.90,1.,max(max(rgb.r,rgb.g),rgb.b));
 return mix(prior,max(color,min(prior,max(keep,clipped))),weight);
}
`
