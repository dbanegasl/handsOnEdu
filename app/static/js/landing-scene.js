/**
 * HandsOnEdu — the landing page's wall, drawn with WebGL2 (REQ-025)
 *
 * No library: a limewashed wall with real relief, tempera hand prints with
 * thickness and wetness, and one skinned hand (hand.bin) that casts its shadow.
 * This file only draws; landing-story.js decides what happens and where.
 *
 * World: page pixels. x to the right, y UP (page y negated), z out of the
 * wall; the wall is z = 0, so whatever lies on it stays glued to the page.
 *
 * Per frame: hand → height maps (sun shadow, contact) · prints → paint buffers
 * (normal + wetness, colour) at page position · text blocks "whitewash" the
 * paint under them · wall composite · hand · the 21 points.
 */
(function (global) {
  'use strict';

  const H = global.HO.LandingHand;
  const ATLAS = 5;             // tiles per side: [0, 11] mural hands, 12 brush dab, 13–24 the visitor's own shapes
  const TILE_SPAN = 1.62;      // width of a tile in hand lengths
  const CAMERA = 2300;         // px from the wall
  const MAX_PRINTS = 420;
  const NO_MARKS = new Float32Array(5);

  // ── Shaders ────────────────────────────────────────────────────────────────

  const NOISE = `
float hash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float grad(vec2 i, vec2 f){ float a=hash(i)*6.2832; return dot(vec2(cos(a),sin(a)),f); }
float noise(vec2 p, vec2 per){ vec2 i=floor(p), f=p-i, u=f*f*f*(f*(f*6.-15.)+10.);
  vec2 a=mod(i,per), b=mod(i+1.,per);
  return .5+.72*mix(mix(grad(a,f),grad(vec2(b.x,a.y),f-vec2(1.,0.)),u.x),mix(grad(vec2(a.x,b.y),f-vec2(0.,1.)),grad(b,f-1.),u.x),u.y); }
float fbm(vec2 p, vec2 per){ float s=0.,a=.5; for(int i=0;i<5;i++){ s+=a*noise(p,per); p=p*2.; per*=2.; a*=.5; } return s; }`;

  const FULL = `#version 300 es
out vec2 uv; void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); uv=p*.5+.5; gl_Position=vec4(p,0.,1.); }`;

  // Limewash: slow trowel waves, short crossed brush marks, grain and a few chips. Tileable.
  const WALL_HEIGHT = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;${NOISE}
float marks(vec2 p, vec2 d, vec2 f, float m){ vec2 q=vec2(dot(p,d),dot(p,vec2(-d.y,d.x)))+.010*(vec2(fbm(p*7.,vec2(7.)),fbm(p*7.+3.,vec2(7.)))-.5);
  float n=noise(q*f,f)*.6+noise(q*f*vec2(2.,2.),f*2.)*.4; return (n-.5)*smoothstep(.44,.60,fbm(p*m+d*3.,vec2(m))); }
void main(){ vec2 p=uv; vec2 w=.05*(vec2(fbm(p*4.,vec2(4.)),fbm(p*4.+2.,vec2(4.)))-.5);
  float big=fbm((p+w)*3.,vec2(3.)), mid=fbm((p+w)*11.,vec2(11.));
  float brush=marks(p,vec2(1.,0.),vec2(9.,70.),6.)+marks(p,vec2(1.,1.),vec2(7.,46.),7.)+marks(p,vec2(-1.,1.),vec2(7.,50.),5.)+marks(p,vec2(0.,1.),vec2(8.,64.),8.)*.7;
  float grain=noise(p*380.,vec2(380.))*.55+noise(p*190.,vec2(190.))*.45;
  float pit=smoothstep(.76,.84,noise((p+w*.6)*90.,vec2(90.)))*smoothstep(.52,.70,noise(p*7.,vec2(7.)));
  float h=big*.62+mid*.17+brush*.052+grain*.012-pit*.012;
  h=clamp(h*1.25,0.,.9999); float hi=floor(h*255.)/255.;
  o=vec4(hi,(h-hi)*255.,clamp(.5+brush*.55+(big-.5)*.7+(mid-.5)*.5-pit*.25,0.,1.),1.); }`;

  // One hand print from its 21 points. `press` is how hard each spot touched the
  // wall: pads press, creases and the hollow of the palm barely do. Paint stays
  // where it pressed, piles up at the rim and pulls into veins when the hand leaves.
  const PRINT_HEIGHT = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform vec3 uP[21]; uniform float uSeed, uSpan, uDab;${NOISE}
const vec2 BIG=vec2(4096.);
float cone(vec2 p, vec3 a, vec3 b){ vec2 e=b.xy-a.xy; float t=clamp(dot(p-a.xy,e)/max(dot(e,e),1e-6),0.,1.); return length(p-a.xy-e*t)-mix(a.z,b.z,t); }
// A finger segment is fuller in the middle than at its joints.
float pad(vec2 p, vec3 a, vec3 b){ vec2 e=b.xy-a.xy; float t=clamp(dot(p-a.xy,e)/max(dot(e,e),1e-6),0.,1.); return length(p-a.xy-e*t)-mix(a.z,b.z,t)*(.90+.16*sin(3.14159*t)); }
float smin(float a,float b,float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*k*.25; }
float crease(vec2 p, vec3 a, vec3 b, float w){ vec2 e=normalize(b.xy-a.xy+1e-5); float along=dot(p-b.xy,e)+.18*abs(dot(p-b.xy,vec2(-e.y,e.x))); return exp(-along*along/(w*w))*smoothstep(b.z*1.9,b.z*.8,length(p-b.xy)); }
float line(vec2 p, vec2 a, vec2 c, vec2 b, float w){ float d=1e3; vec2 q=a; for(int i=1;i<=7;i++){ float t=float(i)/7.; vec2 r=mix(mix(a,c,t),mix(c,b,t),t); vec2 e=r-q; d=min(d,length(p-q-e*clamp(dot(p-q,e)/dot(e,e),0.,1.))); q=r; } return exp(-d*d/(w*w)); }
void main(){
  vec2 p=(uv-.5)*uSpan, s=vec2(uSeed*7.13,uSeed*3.7)+64.;
  vec2 w=vec2(fbm(p*8.+s,BIG),fbm(p*8.+s+17.,BIG))-.5, q=p+w*.020;
  float speck=fbm(p*34.+s+w*5.,BIG), fine=noise(p*150.+s,BIG)*.6+noise(p*300.+s,BIG)*.4, slow=fbm(p*6.+s+40.,BIG);
  float r1=hash(vec2(uSeed,3.)), r2=hash(vec2(uSeed,11.)), r3=hash(vec2(uSeed,23.));
  float d=1e3, press=1.;
  if(uDab>.5){ d=length(q*vec2(1.,1.12))-.34+(fbm(p*9.+s,BIG)-.5)*.10; press=.95-.5*smoothstep(-.14,.0,d); }
  else {
    for(int f=0;f<5;f++){ int k=f*4+1; float g=pad(q,uP[k],uP[k+1]);
      if(f>0){ g=smin(g,pad(q,uP[k+1],uP[k+2]),.010); g=smin(g,pad(q,uP[k+2],uP[k+3]),.012);
        press-=.52*crease(q,uP[k],uP[k+1],.0085)+.44*crease(q,uP[k+1],uP[k+2],.0070)+.60*crease(q,uP[k+1],vec3(mix(uP[k].xy,uP[k+1].xy,.36),uP[k].z),.013); }
      else { g=smin(g,pad(q,uP[2],uP[3]),.02); g=smin(g,pad(q,uP[3],uP[4]),.012); press-=.60*crease(q,uP[2],uP[3],.0085); }
      d=min(d,g); }
    vec2 up=normalize((uP[5].xy+uP[17].xy)*.5-uP[0].xy+1e-5), sd=normalize(uP[5].xy-uP[17].xy+1e-5);
    vec3 hyp=vec3(uP[0].xy+up*.130-sd*.082,.112), the=vec3(uP[0].xy+up*.140+sd*.080,.118);
    float palm=cone(q,vec3(uP[5].xy,.070),vec3(uP[9].xy,.068)); palm=smin(palm,cone(q,vec3(uP[9].xy,.068),vec3(uP[13].xy,.064)),.03);
    palm=smin(palm,cone(q,vec3(uP[13].xy,.064),vec3(uP[17].xy,.062)),.03); palm=smin(palm,cone(q,vec3(uP[17].xy,.064),hyp),.05);
    palm=smin(palm,cone(q,hyp,the),.04); palm=smin(palm,cone(q,the,vec3(uP[2].xy,.052)),.05);
    palm=smin(palm,cone(q,vec3(uP[5].xy,.060),the),.05); palm=min(palm,cone(q,hyp,vec3(uP[9].xy,.09)));
    d=smin(d,palm,.03);
    // The hollow of the palm: a crescent that every hand leaves in its own way, some hardly at all.
    vec2 c=uP[0].xy+up*(.30+.05*r1)-sd*(.030*r2), r=vec2(dot(q-c,sd),dot(q-c,up)); r.x+=.9*r.y*r.y-.10*r.y; r+=w*.09;
    press-=(.45+.62*r3)*exp(-dot(r*vec2(13.5-4.*r1,6.8),r*vec2(13.5-4.*r1,6.8)));
    // Lines of the palm: thumb, head and heart.
    vec2 k5=uP[5].xy, k17=uP[17].xy, w0=uP[0].xy;
    press-=.62*line(q,k5+sd*.045-up*.075,w0+up*.27+sd*.000,w0+up*.075+sd*.012,.0072)+.50*line(q,k5+sd*.04-up*.085,w0+up*.30-sd*.01,k17-up*.150-sd*.03,.0062)+.50*line(q,k17-sd*.035-up*.075,mix(k5,k17,.45)-up*.10,mix(k5,k17,.22)-up*.012,.0062);
  }
  float e=-d+(fine-.5)*.006+(speck-.5)*.008;
  press+=(slow-.5)*.62-.20*smoothstep(.014,.0,e);
  float body=smoothstep(-.0012,.0045,e);
  float keep=smoothstep(.20,.40,press+(speck-.5)*1.25+(fine-.5)*.42);
  float cov=body*keep;
  // Drops around the hand.
  vec2 g=floor(p*17.+s), r=fract(p*17.+s); float rnd=hash(g+uSeed*9.);
  float drop=length(r-.5-(vec2(hash(g+3.),hash(g+5.))-.5)*.5)-(.05+.17*hash(g+8.));
  float dr=uDab>.5?0.:step(.92,rnd)*smoothstep(.15,.05,d)*step(.014,d)*smoothstep(.03,-.03,drop); cov=max(cov,dr);
  // Paint pulls into short veins where the skin lets go, and gathers at the rim.
  float rid=1.-abs(2.*fbm(p*21.+s+w*11.,BIG)-1.); rid=smoothstep(.70,1.,rid);
  float edge=min(e,(press+(speck-.5)*1.25-.30)*.040), rim=exp(-pow((edge-.0065)/.0056,2.));
  float body2=smoothstep(.0,.05,e), thick=.42*rim+.26*rid*body2+.30*(slow-.5)+.22*(speck-.5);
  float h=cov*(.30+.20*rim+.085*rid*body2+.05*speck+.05*fine)+dr*.22;
  h=clamp(h,0.,.9999); float hi=floor(h*255.)/255.;
  cov=max(cov*mix(.80,1.,smoothstep(-.30,.12,thick+(press-.6)*.5)),dr);
  o=vec4(hi,(h-hi)*255.,cov,clamp(.42+thick,0.,1.)); }`;

  const RELIEF = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D uT; uniform vec4 uRect; uniform float uK, uMode; uniform vec2 uPx;
float h(vec2 d){ vec2 q=uv+d*uPx; if(uMode<.5) q=fract(q); vec4 t=texture(uT,q); return t.r+t.g/255.; }
void main(){ vec4 t=texture(uT,uv);
  float x=h(vec2(1.,0.))-h(vec2(-1.,0.)), y=h(vec2(0.,1.))-h(vec2(0.,-1.));
  x+=.5*(h(vec2(2.,0.))-h(vec2(-2.,0.))); y+=.5*(h(vec2(0.,2.))-h(vec2(0.,-2.)));
  vec2 n=-vec2(x,y)*uK; n/=max(1.,length(n));
  if(uMode<.5) o=vec4(n*.5+.5,h(vec2(0.)),t.b); else o=vec4(n*.5+.5,t.a,t.b); }`;

  const PRINT_VS = `#version 300 es
layout(location=0) in vec4 aBox; layout(location=1) in vec4 aTile; layout(location=2) in vec4 aInk; layout(location=3) in float aAlpha;
uniform vec4 uView; out vec2 vUv; out vec4 vInk; flat out vec4 vRot; out float vAlpha;
void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; float cs=cos(aTile.x), sn=sin(aTile.x);
  vec2 p=aBox.xy+mat2(cs,sn,-sn,cs)*(c*vec2(aBox.z,aBox.w));
  float t=aTile.y; vec2 cell=vec2(mod(t,${ATLAS}.),floor(t/${ATLAS}.)); vec2 l=c*vec2(aTile.z,1.)*.5+.5;
  vUv=(cell+clamp(l,.003,.997))/${ATLAS}.; vInk=aInk; vAlpha=aAlpha; vRot=vec4(cs,sn,aTile.z,aTile.w);
  gl_Position=vec4((p-uView.xy)*uView.zw,0.,1.); }`;
  const PRINT_FS = `#version 300 es
precision highp float; in vec2 vUv; in vec4 vInk; in float vAlpha; flat in vec4 vRot; uniform sampler2D uT; uniform float uFlat;
layout(location=0) out vec4 a; layout(location=1) out vec4 b;
void main(){ vec4 t=texture(uT,vUv); float cov=t.a*vAlpha; if(uFlat>.5) cov=smoothstep(.25,.55,t.a)*vAlpha;
  if(vInk.a<0.){ float g=textureLod(uT,vUv,4.).a; cov=smoothstep(.22,.32,g)*smoothstep(.62,.52,g); } // the free place, only its outline
  vec2 n=t.rg*2.-1.; n.x*=vRot.z; n=mat2(vRot.x,vRot.y,-vRot.y,vRot.x)*n;
  vec3 ink=mix(vInk.rgb,vInk.rgb*vInk.rgb*1.05,clamp((t.b-.42)*.95,-.35,.8)*(1.-uFlat));
  a=vec4((n*.5+.5),max(vInk.a,0.),1.)*cov; b=vec4(ink,1.)*cov; }`;

  const WASH_VS = `#version 300 es
layout(location=0) in vec4 aBox; uniform vec4 uView; out vec2 vP; flat out vec2 vH;
void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vH=aBox.zw; vP=c*(aBox.zw+26.); vec2 p=aBox.xy+vP; gl_Position=vec4((p-uView.xy)*uView.zw,0.,1.); }`;
  const WASH_FS = `#version 300 es
precision highp float; in vec2 vP; flat in vec2 vH; uniform float uFlat; out vec4 o;${NOISE}
void main(){ vec2 q=abs(vP)-vH; float d=length(max(q,0.))+min(max(q.x,q.y),0.); d+=(noise((vP+400.)*vec2(.02,.12),vec2(4096.))-.5)*18.*(1.-uFlat);
  o=vec4(1.-smoothstep(4.,uFlat>.5?8.:20.,d)); }`;

  const SKIN = `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in uvec4 aJoint; layout(location=3) in vec4 aWeight;
uniform vec4 uBones[${H.JOINTS * 3}]; uniform vec4 uRoot[3]; uniform float uArm;
vec4 row(int r){ return aWeight.x*uBones[int(aJoint.x)*3+r]+aWeight.y*uBones[int(aJoint.y)*3+r]+aWeight.z*uBones[int(aJoint.z)*3+r]+aWeight.w*uBones[int(aJoint.w)*3+r]; }
void skin(out vec3 p, out vec3 n){ vec3 q=aPos; q.y-=uArm*smoothstep(-.062,-.112,q.y);
  vec4 h=vec4(q,1.); vec4 a=row(0),b=row(1),c=row(2); vec4 s=vec4(dot(a,h),dot(b,h),dot(c,h),1.); vec3 m=vec3(dot(a.xyz,aNor),dot(b.xyz,aNor),dot(c.xyz,aNor));
  p=vec3(dot(uRoot[0],s),dot(uRoot[1],s),dot(uRoot[2],s)); n=vec3(dot(uRoot[0].xyz,m),dot(uRoot[1].xyz,m),dot(uRoot[2].xyz,m));
  p.z=p.z>6.?p.z:max(.6,6.-(6.-p.z)*.25); }`;

  // Height above the wall seen along the light: the same map shades the wall and the hand.
  const DEPTH_VS = `#version 300 es
${SKIN}
uniform vec4 uMap; uniform vec2 uShear;
void main(){ vec3 p,n; skin(p,n); vec2 s=p.xy-p.z*uShear; gl_Position=vec4((s-uMap.xy)/uMap.z,1.-2.*clamp(p.z/uMap.w,0.,1.),1.); }`;
  const DEPTH_FS = `#version 300 es
precision mediump float; void main(){}`;

  const LIGHT = `
uniform highp sampler2D uSunMap, uTopMap; uniform vec4 uMap; uniform vec4 uTop; uniform vec3 uSun; uniform vec4 uLamp; uniform float uFlat, uHandOn;
float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
float heightAt(highp sampler2D m, vec4 box, vec2 s){ vec2 q=(s-box.xy)/box.z*.5+.5; if(q.x<=0.||q.y<=0.||q.x>=1.||q.y>=1.) return 0.; return (1.-texture(m,q).r)*box.w; }
float sunlight(vec3 p, float bias){ if(uHandOn<.5) return 1.; vec2 s=p.xy-p.z*uSun.xy/uSun.z; vec2 q=(s-uMap.xy)/uMap.z; if(max(abs(q.x),abs(q.y))>1.) return 1.;
  float a=ign(gl_FragCoord.xy)*6.2832, n=0., z=0.; float r0=uMap.z*.075;
  for(int i=0;i<8;i++){ float r=sqrt((float(i)+.5)/8.), t=float(i)*2.39996+a; float h=heightAt(uSunMap,uMap,s+vec2(cos(t),sin(t))*r*r0)-p.z; if(h>bias){ n+=1.; z+=h; } }
  if(n<.5) return 1.; float w=clamp(z/n*.10,uMap.z*.0035,uMap.z*.09); float lit=0.;
  for(int i=0;i<18;i++){ float r=sqrt((float(i)+.5)/18.), t=float(i)*2.39996+a; lit+=step(heightAt(uSunMap,uMap,s+vec2(cos(t),sin(t))*r*w)-p.z,bias); }
  return lit/18.; }
float contact(vec2 p, float z){ if(uHandOn<.5) return 1.; vec2 q=(p-uTop.xy)/uTop.z; if(max(abs(q.x),abs(q.y))>1.) return 1.;
  float a=ign(gl_FragCoord.xy+7.)*6.2832, o=0., R=uTop.z*.16; for(int i=0;i<10;i++){ float r=sqrt((float(i)+.5)/10.), t=float(i)*2.39996+a;
    float h=heightAt(uTopMap,uTop,p+vec2(cos(t),sin(t))*r*R)-z; o+=h>1.?1./(1.+h*h/(R*R*.10)):0.; }
  return 1.-.62*o/10.; }
vec3 lin(vec3 c){ return c*c*(c*.305306+.682171)+c*.012522; }
vec3 srgb(vec3 c){ c=max(c,0.); return mix(1.055*pow(c,vec3(.41666))-.055,c*12.92,step(c,vec3(.0031308))); }`;

  const WALL_FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; ${LIGHT}
uniform sampler2D uWall, uA, uB, uWash; uniform vec4 uScreen; uniform vec3 uBase, uShade, uSunTint; uniform float uRelief, uNight, uTime, uBand; uniform vec3 uBandInk; uniform vec2 uLightBox, uSoft;
void main(){
  vec2 p=uScreen.xy+uv*uScreen.zw; float cal=texture(uWash,uv).r, bare=1.-cal; vec4 g=texture(uA,uv)*bare, k=texture(uB,uv)*bare; float cov=k.a;
  if(uFlat>.5){ vec3 c=mix(uBase,k.rgb/max(cov,.001),step(.5,cov)); if(p.y<uBand) c=mix(uBandInk,k.rgb/max(cov,.001),step(.5,cov)*0.); o=vec4(c,1.); return; }
  vec2 t=vec2(p.x,-p.y)/860.; vec4 w=texture(uWall,t), v=texture(uWall,t*.31+vec2(.37,.11)); w.g=1.-w.g; v.g=1.-v.g;
  vec2 n=((w.rg-.5)*1.25+(v.rg-.5)*.9)*uRelief*(1.-.72*cal);
  float band=smoothstep(1.6,-1.6,p.y-uBand+(w.b-.5)*7.); // painted dado at the foot of the wall
  vec2 pn=(g.rg-.5*cov)*2.; float wet=cov>.01?g.b/cov:0.;
  vec3 N=normalize(vec3(n*(1.-.55*cov)*mix(1.,.75,band)+pn*vec2(1.,1.)*1.15,1.));
  vec3 sun=normalize(uSun); float sh=sunlight(vec3(p,0.),2.), ao=contact(p,0.);
  sh=mix(sh,1.-(1.-sh)*uSoft.y,cal*(1.-uNight)); ao=mix(ao,1.-(1.-ao)*uSoft.y,cal); // text keeps 7:1 even inside the shadow
  float face=clamp(dot(N,sun)/sun.z,0.,2.2); face=mix(1.,face,.62);
  // Sunlight falls off towards the far corner and leaves the frame of a window on the wall.
  vec2 c=(p-uScreen.xy)/uScreen.zw; float fall=mix(1.,.905,smoothstep(.15,1.5,length((c-vec2(.18,.92))*vec2(1.,.9))));
  vec3 base=lin(uBase)*(1.+(w.a-.5)*.10+(v.a-.5)*.06);
  base=mix(base,lin(uBandInk)*(1.+(w.a-.5)*.20),band);
  vec3 ink=lin(k.rgb/max(cov,.001)); vec3 alb=mix(base,ink,cov);
  float direct=uSoft.x, amb=1.-direct;
  vec3 light=vec3(amb)*mix(.62,1.,ao)+direct*face*sh*uSunTint; light*=fall*mix(uShade,vec3(1.),sh);
  vec3 L=vec3(uLamp.xy-p,uLamp.z); float ld=length(L); L/=ld; float lamp=uLamp.w*pow(uLamp.z/ld,2.4); float lf=clamp(dot(N,L)/max(L.z,.2),0.,2.5);
  vec3 lampInk=mix(vec3(1.,.97,.90),vec3(1.,.86,.62),uNight);
  vec3 col;
  if(uNight>.5){ vec3 night=vec3(.50,.58,.82)*mix(.7,1.,ao)*(.55+.45*face)*mix(.7,1.,sh)*1.72; col=alb*night+alb*lampInk*lamp*lf*mix(1.05,2.6,cov); }
  else col=alb*light+alb*lampInk*lamp*(lf-1.)*.55;
  // Wet tempera: the sun and the lamp glide over the ridges; it goes matte as it dries.
  if(cov>.01){ vec3 V=normalize(vec3((uScreen.xy+uScreen.zw*.5-p),${CAMERA}.)); float gl=mix(18.,150.,wet), amt=mix(.05,1.,wet)*cov;
    vec3 h1=normalize(sun+V), h2=normalize(L+V); float s1=pow(max(dot(N,h1),0.),gl)*sh*(1.-uNight*.75), s2=pow(max(dot(N,h2),0.),gl*1.2)*lamp*mix(1.6,2.2,uNight);
    vec3 R=reflect(-V,N); float win=smoothstep(.10,.0,abs(R.x+.42)-.17)*smoothstep(.10,.0,abs(R.y-.36)-.20);
    col+=(s1*.55+s2*.85+win*.20*(1.-uNight*.8))*amt; }
  o=vec4(srgb(col)+(ign(gl_FragCoord.xy)-.5)/255.,1.); }`;

  const HAND_VS = `#version 300 es
${SKIN}
uniform vec4 uEye; uniform vec2 uHalf, uMid; uniform float uMark[5]; out vec3 vP, vN, vRest; out float vMark;
float marked(uint j, float w){ int i=int(j); if(i<5) return i>1?w*uMark[0]:0.; return (i-5)%5>0?w*uMark[(i-5)/5+1]:0.; } // the finger, without its bone inside the palm
void main(){ vec3 p,n; skin(p,n); vMark=marked(aJoint.x,aWeight.x)+marked(aJoint.y,aWeight.y)+marked(aJoint.z,aWeight.z)+marked(aJoint.w,aWeight.w); vP=p; vN=n; vRest=aPos; float w=uEye.z-p.z; gl_Position=vec4(((p.xy-uEye.xy)*uEye.z+(uEye.xy-uMid)*w)/uHalf,(1.-2.*(p.z+400.)/1800.)*w,w); }`;
  const HAND_FS = `#version 300 es
precision highp float; in vec3 vP, vN, vRest; in float vMark; out vec4 o; ${LIGHT}
uniform sampler2D uWall; uniform vec4 uEye; uniform vec3 uMarkInk, uInkA, uInkB, uPlaster, uOutline, uSunTint; uniform float uFlow, uWet, uNight, uSeed, uDip;
const vec4 RUNS[6]=vec4[6](vec4(-2.5,.0016,.014,0.),vec4(-1.75,.0011,.006,0.),vec4(-.55,.0018,.021,0.),vec4(.35,.0012,.009,0.),vec4(1.25,.0016,.017,0.),vec4(2.35,.0011,.007,0.));
float win(vec3 r, vec3 d, vec2 s){ vec3 x=normalize(cross(vec3(0.,1.,0.),d)), y=cross(d,x); float k=dot(r,d); if(k<=0.) return 0.; vec2 q=vec2(dot(r,x),dot(r,y))/k;
  vec2 a=smoothstep(s+.05,s-.05,abs(q)); vec2 m=smoothstep(.012,.045,abs(abs(q)-vec2(0.,s.y*.33))); return a.x*a.y*m.x*m.y; }
void main(){
  vec3 N=normalize(vN), V=normalize(vec3(uEye.xy,uEye.z)-vP);
  if(uFlat>.5){ float e=smoothstep(.34,.22,abs(dot(N,V))); o=vec4(mix(mix(uInkB,uMarkInk,step(.5,vMark)),uOutline,e),1.); return; }
  vec4 t=texture(uWall,vRest.xy*vec2(5.,3.)+vRest.z*2.+uSeed), t2=texture(uWall,vRest.xy*vec2(15.,8.)+vRest.z*4.);
  // The plaster hand was dipped to the wrist: an uneven line with a few runs.
  float ang=atan(vRest.x+.009,vRest.z+.036), line=uDip-.007*(t.b-.5)-.0035*sin(ang*3.+1.), run=1.;
  for(int i=0;i<6;i++){ vec4 r=RUNS[i]; float x=abs(mod(ang-r.x+3.14159,6.28318)-3.14159)*.027, y=line-vRest.y; run=min(run,length(vec2(x,max(0.,y-r.z)))-r.y*mix(1.7,1.,smoothstep(0.,.006,y))); }
  float k0=min(vRest.y>line?-(vRest.y-line):line-vRest.y,run); float painted=smoothstep(.0007,-.0007,k0);
  float bead=exp(-pow((k0+.0016)/.0014,2.));
  float flow=(vRest.y+.09)/.23+(t.b-.5)*.10+(t2.b-.5)*.05; float mixv=smoothstep(-.012,.012,uFlow*1.25-.12-flow);
  vec3 ink=lin(mix(uInkA,uInkB,mixv)); float front=exp(-pow((uFlow*1.25-.12-flow)/.035,2.))*step(.001,uFlow)*step(uFlow,.999);
  vec3 alb=mix(lin(uPlaster),ink*(1.+(t.a-.5)*.20),painted);
  float mark=smoothstep(.44,.56,vMark+(t.b-.5)*.16); alb=mix(alb,lin(uMarkInk)*(1.+(t.a-.5)*.20),mark); painted=max(painted,mark); // fingers in another paint (hand.marks)
  vec3 gx=vec3((t.rg-.5)*.30+(t2.rg-.5)*.05,0.); N=normalize(N+(gx-N*dot(gx,N))*mix(.35,.55,painted));
  vec3 L=normalize(uSun); float nl=dot(N,L), nv=max(dot(N,V),0.); float sh=sunlight(vP+normalize(vN)*uMap.z*.022,uMap.z*.010);
  float wrap=clamp((nl+.28)/1.28,0.,1.); float dif=wrap*wrap*mix(.0,1.,sh);
  float up=.5+.5*N.y, toWall=clamp(-N.z,0.,1.); float near=1./(1.+vP.z*.004);
  vec3 sky=mix(vec3(.74,.72,.70),vec3(1.02,1.05,1.12),up); vec3 amb=sky*(.42+.20*toWall*near)*mix(.68,1.,smoothstep(-1.,.6,N.z+.6*N.y));
  float occ=mix(contact(vP.xy,vP.z),1.,.35);
  vec3 lampL=vec3(uLamp.xy-vP.xy,uLamp.z+60.-vP.z*.5); float ld=length(lampL); lampL/=ld; float lamp=uLamp.w*pow(min(1.,uLamp.z*1.25/ld),2.);
  vec3 lampInk=mix(vec3(1.,.97,.90),vec3(1.,.86,.62),uNight);
  vec3 col;
  if(uNight>.5){ amb*=vec3(.50,.55,.74); col=alb*(amb*occ+vec3(.80,.86,1.05)*.72*dif+lampInk*lamp*1.5*clamp((dot(N,lampL)+.2)/1.2,0.,1.)); }
  else { col=alb*(amb*occ+1.02*dif*uSunTint+lampInk*lamp*.20*clamp(dot(N,lampL),0.,1.)); col+=alb*alb*.10*(1.-dif)*occ; }
  float wet=painted*uWet; vec3 R=reflect(-V,N); float F=.045+.955*pow(1.-nv,5.);
  float w1=win(R,normalize(vec3(-.62,.50,.62)),vec2(.42,.62)), w2=win(R,normalize(vec3(.90,.10,.42)),vec2(.16,.80));
  vec3 hs=normalize(L+V), hl=normalize(lampL+V); float gs=pow(max(dot(N,hs),0.),mix(26.,190.,wet)), gl=pow(max(dot(N,hl),0.),mix(26.,150.,wet));
  float day=1.-uNight*.45; float sp=(w1*.62+w2*.24)*day*mix(.0,1.,wet)*(F*3.2+.10)+gs*sh*mix(.03,.75,wet)*day+gl*lamp*mix(.03,.8,wet)*mix(.35,1.,uNight);
  sp+=F*.34*day*wet*smoothstep(-.4,.8,R.y)+(bead*.12+front*.10)*wet;
  col+=sp*mix(vec3(1.),alb,.12);
  col=mix(col,vec3(1.)-exp(-col*1.0),smoothstep(.75,1.6,max(col.r,max(col.g,col.b)))*.6);
  o=vec4(srgb(col)+(ign(gl_FragCoord.xy)-.5)/255.,1.); }`;

  const MARK_VS = `#version 300 es
layout(location=0) in vec4 aSeg; layout(location=1) in vec4 aKind; uniform vec4 uEye; uniform vec2 uHalf; out vec2 vP; flat out vec4 vK; flat out float vL;
void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vec2 e=aSeg.zw-aSeg.xy; float l=length(e); vec2 x=l>.01?e/l:vec2(1.,0.), y=vec2(-x.y,x.x); float r=aKind.x+2.;
  vL=l; vP=vec2(c.x>0.?l+r:-r,c.y*r); vK=aKind; vec2 p=aSeg.xy+x*vP.x+y*vP.y; gl_Position=vec4((p-uEye.xy)/uHalf,0.,1.); }`;
  const MARK_FS = `#version 300 es
precision highp float; in vec2 vP; flat in vec4 vK; flat in float vL; uniform vec3 uIn, uRim; uniform float uPxr; out vec4 o;
void main(){ float d=length(vec2(vP.x-clamp(vP.x,0.,vL),vP.y))-vK.x; float aa=.8/uPxr; float a=smoothstep(aa,-aa,d); float core=smoothstep(aa,-aa,d+vK.y); o=vec4(mix(uRim,uIn,core),1.)*a*vK.z; }`;

  // ── GL helpers ─────────────────────────────────────────────────────────────

  function program(gl, vs, fs) {
    const p = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([type, src]) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    });
    gl.linkProgram(p);
    return p;
  }

  /** Uniform locations by name, looked up once; throws if the program did not build. */
  function inspect(gl, p, name) {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const logs = gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join('\n');
      throw new Error('landing-scene: ' + name + ': ' + gl.getProgramInfoLog(p) + '\n' + logs);
    }
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const key = gl.getActiveUniform(p, i).name.replace('[0]', '');
      u[key] = gl.getUniformLocation(p, key);
    }
    return { p: p, u: u };
  }

  function texture(gl, w, h, format, filter, wrap, mips) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  }

  function target(gl, colors, depth) {
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    colors.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    if (colors.length) gl.drawBuffers(colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    else { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
    gl.disable(gl.SCISSOR_TEST); // Firefox warns when a texture is first written by parts
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | (depth ? gl.DEPTH_BUFFER_BIT : 0));
    return f;
  }

  /** Mesh and skeleton from hand.bin (layout: scripts/landing/build_hand.py). */
  function parseHand(buffer) {
    const head = new DataView(buffer);
    if (head.getUint32(0, true) !== 0x31484f48) throw new Error('hand.bin: unknown format');
    const nv = head.getUint32(4, true), nt = head.getUint32(8, true), nj = head.getUint32(12, true);
    let at = 16;
    const rest = new Float32Array(buffer.slice(at, at += nj * 28));
    const box = new Float32Array(buffer.slice(at, at += 24));
    const bytes = new Uint8Array(buffer);
    const u16 = (n) => { const out = new Uint16Array(n); for (let i = 0; i < n; i++) out[i] = bytes[at + i] | (bytes[at + n + i] << 8); at += 2 * n; return out; };
    const u8 = (n) => bytes.subarray(at, at += n);
    // Interleaved: position f32 ×3, normal f32 ×3, joints u8 ×4, weights u8 ×4 = 32 bytes.
    const mesh = new ArrayBuffer(nv * 32), f = new Float32Array(mesh), b = new Uint8Array(mesh);
    for (let a = 0; a < 3; a++) {
      const d = u16(nv);
      for (let i = 0, v = 0; i < nv; i++) { v += d[i] & 1 ? -((d[i] + 1) >> 1) : d[i] >> 1; f[i * 8 + a] = box[a] + (v / 16383) * box[a + 3]; }
    }
    for (let k = 0; k < 8; k++) { const d = u8(nv); for (let i = 0; i < nv; i++) b[i * 32 + 24 + k] = d[i]; }
    const code = u16(nt * 3), index = new Uint16Array(nt * 3);
    for (let i = 0, high = 0; i < index.length; i++) { index[i] = high - code[i]; if (code[i] === 0) high++; }
    for (let i = 0; i < index.length; i += 3) { // smooth normals, weighted by area
      const A = index[i] * 8, B = index[i + 1] * 8, C = index[i + 2] * 8;
      const ux = f[B] - f[A], uy = f[B + 1] - f[A + 1], uz = f[B + 2] - f[A + 2], vx = f[C] - f[A], vy = f[C + 1] - f[A + 1], vz = f[C + 2] - f[A + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      [A, B, C].forEach((o) => { f[o + 3] += x; f[o + 4] += y; f[o + 5] += z; });
    }
    for (let o = 0; o < nv * 8; o += 8) { const n = Math.hypot(f[o + 3], f[o + 4], f[o + 5]) || 1; f[o + 3] /= n; f[o + 4] /= n; f[o + 5] /= n; }
    return { rest: rest, vertices: mesh, index: index };
  }

  // ── Scene ──────────────────────────────────────────────────────────────────

  function Scene(canvas, gl, hand, options) {
    this.canvas = canvas;
    this.gl = gl;
    this.rig = H.createRig(hand.rest);
    this.restInv = this.rig.rot.map((q) => H.qinv(q));
    this.scale = 1;
    this.width = this.height = 0;
    this.stats = { frames: 0, paint: 0 };
    this._paintKey = '';
    this._build(hand, options || {});
  }

  Scene.prototype._build = function (hand, options) {
    const gl = this.gl, P = this._programs = {};
    const only = options.programs; // a box with just the hand (ho-hand3d.js) does not build the ones for prints
    this._pending = Object.entries({
      wallHeight: [FULL, WALL_HEIGHT], printHeight: [FULL, PRINT_HEIGHT], relief: [FULL, RELIEF], print: [PRINT_VS, PRINT_FS],
      wash: [WASH_VS, WASH_FS], depth: [DEPTH_VS, DEPTH_FS], wall: [FULL, WALL_FS], hand: [HAND_VS, HAND_FS], mark: [MARK_VS, MARK_FS],
    }).filter(([name]) => !only || only.includes(name)).map(([name, src]) => { P[name] = program(gl, src[0], src[1]); return name; });

    const mesh = gl.createBuffer(), index = gl.createBuffer();
    this.handVao = gl.createVertexArray();
    gl.bindVertexArray(this.handVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh);
    gl.bufferData(gl.ARRAY_BUFFER, hand.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, hand.index, gl.STATIC_DRAW);
    for (let i = 0; i < 4; i++) gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_BYTE, 32, 24);
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 32, 28);
    this.indexCount = hand.index.length;

    const instanced = (sizes, max) => {
      const vao = gl.createVertexArray(), buf = gl.createBuffer(), floats = sizes.reduce((a, b) => a + b, 0);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, max * floats * 4, gl.DYNAMIC_DRAW);
      let off = 0;
      sizes.forEach((n, i) => {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, n, gl.FLOAT, false, floats * 4, off);
        gl.vertexAttribDivisor(i, 1);
        off += n * 4;
      });
      return { vao: vao, buf: buf, data: new Float32Array(max * floats), floats: floats, max: max };
    };
    this.printBuf = instanced([4, 4, 4, 1], MAX_PRINTS);
    this.washBuf = instanced([4], 64);
    this.markBuf = instanced([4, 4], 64);
    this.emptyVao = gl.createVertexArray();

    this.tileSize = options.tile || 512;
    const side = this.tileSize * ATLAS;
    this.atlas = texture(gl, side, side, gl.RGBA8, gl.LINEAR, gl.CLAMP_TO_EDGE, true);
    this.atlasFbo = target(gl, [this.atlas]);
    gl.clearColor(0.5, 0.5, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.tileTmp = texture(gl, this.tileSize, this.tileSize, gl.RGBA8, gl.NEAREST, gl.CLAMP_TO_EDGE);
    this.tileFbo = target(gl, [this.tileTmp]);
    const map = options.map || 768;
    this.mapSize = map;
    this.sunMap = texture(gl, map, map, gl.DEPTH_COMPONENT16, gl.NEAREST, gl.CLAMP_TO_EDGE);
    this.sunFbo = target(gl, [], this.sunMap);
    this.topMap = texture(gl, map >> 2, map >> 2, gl.DEPTH_COMPONENT16, gl.NEAREST, gl.CLAMP_TO_EDGE);
    this.topFbo = target(gl, [], this.topMap);
    this.wallSize = options.wall || 1024;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  /** Wait for the shaders without blocking the page, then bake the textures. */
  Scene.prototype.ready = async function () {
    const gl = this.gl, ext = gl.getExtension('KHR_parallel_shader_compile');
    for (const name of this._pending) {
      const p = this._programs[name];
      while (ext && !gl.isContextLost() && !gl.getProgramParameter(p, ext.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 12));
      if (gl.isContextLost()) throw new Error('landing-scene: context lost');
      this._programs[name] = inspect(gl, p, name);
      await new Promise((r) => setTimeout(r, 0));
    }
    await this._bakeWall();
    return this;
  };

  Scene.prototype._use = function (name) {
    const p = this._programs[name];
    this.gl.useProgram(p.p);
    return p.u;
  };

  Scene.prototype._bind = function (unit, tex, loc) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  };

  /** The GPU has finished what it was given; the page stays free meanwhile. */
  Scene.prototype.settle = async function () {
    const gl = this.gl, fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    do await new Promise((r) => setTimeout(r, 4));
    while (fence && !gl.isContextLost() && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED);
    if (gl.isContextLost()) throw new Error('contexto perdido');
    gl.deleteSync(fence);
  };

  /** Full-target pass in slices, so a slow GPU never blocks the page (nor trips the watchdog). */
  Scene.prototype._slices = async function (w, h, draw) {
    const gl = this.gl, n = 8;
    for (let i = 0; i < n; i++) {
      draw();
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, Math.floor((h * i) / n), w, Math.ceil(h / n));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.SCISSOR_TEST);
      await this.settle();
    }
  };

  Scene.prototype._bakeWall = async function () {
    const gl = this.gl, n = this.wallSize;
    const raw = texture(gl, n, n, gl.RGBA8, gl.NEAREST, gl.REPEAT);
    const f1 = target(gl, [raw]);
    await this._slices(n, n, () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, f1);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
      gl.viewport(0, 0, n, n);
      gl.bindVertexArray(this.emptyVao);
      this._use('wallHeight');
    });
    this.wall = texture(gl, n, n, gl.RGBA8, gl.LINEAR, gl.REPEAT, true);
    const f2 = target(gl, [this.wall]);
    const u = this._use('relief');
    this._bind(0, raw, u.uT);
    gl.uniform1f(u.uMode, 0); gl.uniform1f(u.uK, 9 * (n / 1024)); gl.uniform2f(u.uPx, 1 / n, 1 / n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, this.wall);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.deleteFramebuffer(f1); gl.deleteFramebuffer(f2); gl.deleteTexture(raw);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    await this.settle();
  };

  /**
   * Paint a hand print into tile `slot`. `points`: 21 × [x, y] in hand lengths,
   * centred on the palm, y up; `radius`: 21 finger half-widths. Omit both for a brush dab.
   */
  Scene.prototype.bakeTile = function (slot, points, radius, seed) {
    const gl = this.gl, n = this.tileSize;
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.tileFbo);
    gl.viewport(0, 0, n, n);
    let u = this._use('printHeight');
    const data = new Float32Array(63);
    if (points) points.forEach((p, i) => { data[i * 3] = p[0]; data[i * 3 + 1] = p[1]; data[i * 3 + 2] = radius[i]; });
    gl.uniform3fv(u.uP, data);
    gl.uniform1f(u.uSeed, seed || 1); gl.uniform1f(u.uSpan, points ? TILE_SPAN : 1); gl.uniform1f(u.uDab, points ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.atlasFbo);
    gl.viewport((slot % ATLAS) * n, Math.floor(slot / ATLAS) * n, n, n);
    u = this._use('relief');
    this._bind(0, this.tileTmp, u.uT);
    gl.uniform1f(u.uMode, 1); gl.uniform1f(u.uK, 5.5 * (n / 512)); gl.uniform2f(u.uPx, 1 / n, 1 / n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._mips = true;
    this._paintKey = '';
  };

  Scene.prototype.resize = function (width, height, scale) {
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (w === this.canvas.width && h === this.canvas.height && this.paintA) { this.width = width; this.height = height; this.scale = scale; return; }
    const gl = this.gl;
    this.width = width; this.height = height; this.scale = scale;
    this.canvas.width = w; this.canvas.height = h;
    [this.paintA, this.paintB, this.wash].forEach((t) => t && gl.deleteTexture(t));
    [this.paintFbo, this.washFbo].forEach((f) => f && gl.deleteFramebuffer(f));
    this.paintA = texture(gl, w, h, gl.RGBA8, gl.LINEAR, gl.CLAMP_TO_EDGE);
    this.paintB = texture(gl, w, h, gl.RGBA8, gl.LINEAR, gl.CLAMP_TO_EDGE);
    this.paintFbo = target(gl, [this.paintA, this.paintB]);
    this.washW = Math.ceil(w / 4); this.washH = Math.ceil(h / 4);
    this.wash = texture(gl, this.washW, this.washH, gl.R8, gl.LINEAR, gl.CLAMP_TO_EDGE);
    this.washFbo = target(gl, [this.wash]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._paintKey = '';
  };

  const hex = (c) => [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];

  /** `look`: colours and light of the contrast mode (landing-story.js LOOKS). */
  Scene.prototype.setLook = function (look) {
    this.look = look;
    this._base = hex(look.wall); this._band = hex(look.band); this._plaster = hex(look.plaster || '#EFECE4');
    this._outline = hex(look.outline || look.wall);
    this._paintKey = '';
  };

  Scene.prototype._drawPaint = function (view, prints, version) {
    const gl = this.gl;
    const key = [view.x, view.y, this.canvas.width, this.canvas.height, version].join();
    if (key === this._paintKey) return;
    this._paintKey = key;
    this.stats.paint++;
    this._washDirty = true;
    if (this._mips) { gl.bindTexture(gl.TEXTURE_2D, this.atlas); gl.generateMipmap(gl.TEXTURE_2D); this._mips = false; }
    const buf = this.printBuf, d = buf.data;
    let n = 0;
    for (const p of prints) {
      const r = (p.size * TILE_SPAN) / 2;
      if (n >= buf.max || p.alpha <= 0 || p.y - r > view.y + view.h || p.y + r < view.y || p.x - r > view.x + view.w || p.x + r < view.x) continue;
      const o = n++ * buf.floats, c = p.rgb;
      d[o] = p.x; d[o + 1] = -p.y; d[o + 2] = r * (p.stretch || 1); d[o + 3] = r;
      d[o + 4] = p.rot || 0; d[o + 5] = p.tile; d[o + 6] = p.mirror ? -1 : 1; d[o + 7] = 0;
      d[o + 8] = c[0]; d[o + 9] = c[1]; d[o + 10] = c[2]; d[o + 11] = p.wet; d[o + 12] = p.alpha;
    }
    this.painted = n;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.paintFbo);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    if (!n) return;
    const box = [view.x + view.w / 2, -(view.y + view.h / 2), 2 / view.w, 2 / view.h];
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    let u = this._use('print');
    gl.uniform4fv(u.uView, box); gl.uniform1f(u.uFlat, this.look.flat ? 1 : 0);
    this._bind(0, this.atlas, u.uT);
    gl.bindVertexArray(buf.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * buf.floats);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.disable(gl.BLEND);
  };

  /** Mask of the text blocks: there the wall shows clean lime, as if repainted before lettering. */
  Scene.prototype._drawWash = function (view, washes) {
    const gl = this.gl, buf = this.washBuf;
    let m = 0;
    for (const w of washes) {
      if (m >= buf.max || w.y > view.y + view.h + 30 || w.y + w.h < view.y - 30) continue;
      buf.data.set([w.x + w.w / 2, -(w.y + w.h / 2), w.w / 2, w.h / 2], m++ * 4);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.washFbo);
    gl.viewport(0, 0, this.washW, this.washH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!m) return;
    const u = this._use('wash');
    gl.uniform4f(u.uView, view.x + view.w / 2, -(view.y + view.h / 2), 2 / view.w, 2 / view.h);
    gl.uniform1f(u.uFlat, this.look.flat ? 1 : 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    gl.bindVertexArray(buf.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.data, 0, m * 4);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, m);
    gl.disable(gl.BLEND);
  };

  /** Joint matrices of a pose and the hand's place in the world; keeps the 21 points in page pixels. */
  Scene.prototype.poseHand = function (hand) {
    const s = H.solve(this.rig, hand.pose), bones = this._bones || (this._bones = new Float32Array(H.JOINTS * 12));
    for (let i = 0; i < H.JOINTS; i++) {
      const q = H.qmul(s.rot[i], this.restInv[i]), r = H.qrot(q, this.rig.pos[i]), t = [s.pos[i][0] - r[0], s.pos[i][1] - r[1], s.pos[i][2] - r[2]];
      const x = H.qrot(q, [1, 0, 0]), y = H.qrot(q, [0, 1, 0]), z = H.qrot(q, [0, 0, 1]);
      for (let k = 0; k < 3; k++) bones.set([x[k], y[k], z[k], t[k]], i * 12 + k * 4);
    }
    const k = hand.size / H.HAND, m = hand.mirror ? -1 : 1, q = hand.rot;
    const c = [-0.010, 0.012, -0.034]; // centre of the palm: the hand turns around it
    const ax = H.qrot(q, [k * m, 0, 0]), ay = H.qrot(q, [0, k, 0]), az = H.qrot(q, [0, 0, k]);
    const at = [hand.x, -hand.y, hand.z], root = this._root || (this._root = new Float32Array(12));
    for (let i = 0; i < 3; i++) root.set([ax[i], ay[i], az[i], at[i] - (ax[i] * c[0] + ay[i] * c[1] + az[i] * c[2])], i * 4);
    this.points = H.landmarks(s).map((p) => [0, 1, 2].map((i) => root[i * 4] * p[0] + root[i * 4 + 1] * p[1] + root[i * 4 + 2] * p[2] + root[i * 4 + 3]));
    this._mirrored = m < 0;
  };

  Scene.prototype._drawHand = function (u, arm) {
    const gl = this.gl;
    gl.uniform4fv(u.uBones, this._bones); gl.uniform4fv(u.uRoot, this._root); gl.uniform1f(u.uArm, arm || 0);
    gl.bindVertexArray(this.handVao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
  };

  Scene.prototype._light = function (u, view, on) {
    const gl = this.gl, l = view.lamp;
    this._bind(3, this.sunMap, u.uSunMap); this._bind(4, this.topMap, u.uTopMap);
    gl.uniform4fv(u.uMap, this._map || [0, 0, 1, 1]); gl.uniform4fv(u.uTop, this._topBox || [0, 0, 1, 1]);
    gl.uniform3fv(u.uSun, view.sun); gl.uniform4f(u.uLamp, l.x, -l.y, l.z, l.power);
    gl.uniform1f(u.uFlat, this.look.flat ? 1 : 0); gl.uniform1f(u.uHandOn, on && !this.look.flat ? 1 : 0);
  };

  /**
   * view: {x, y, w, h (page px), sun [x,y,z], sunTint, lamp {x,y,z,power}, band (page y)}
   * hand: {x, y (page px, palm), z, size, rot, pose, mirror, arm, inkA, inkB, flow, wet, dip, points 0–1,
   *   marks [thumb … little finger, 0–1], markInk} or null
   */
  Scene.prototype.render = function (view, prints, washes, version, hand) {
    const gl = this.gl, look = this.look, w = this.canvas.width, h = this.canvas.height;
    if (gl.isContextLost()) return;
    this.stats.frames++;
    let on = !!hand;
    if (on) {
      this.poseHand(hand);
      const reach = hand.size * (1.15 + (hand.arm || 0) * 3);
      const shift = Math.max(0, hand.z) + hand.size * 0.5;
      on = hand.y + reach > view.y - shift && hand.y - reach < view.y + view.h + shift;
    }
    const arm = hand ? hand.arm || 0 : 0;
    if (on && !look.flat) {
      const zMax = Math.max(80, hand.z + hand.size * 1.1), sx = view.sun[0] / view.sun[2], sy = view.sun[1] / view.sun[2];
      const mid = hand.z, r = hand.size * 0.98 + (hand.size * 0.5) * Math.hypot(sx, sy) * 0.4;
      this._map = [hand.x - mid * sx, -hand.y - mid * sy, r, zMax];
      this._topBox = [hand.x, -hand.y, hand.size * 1.05, zMax];
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
      const u = this._use('depth');
      [[this.sunFbo, this._map, sx, sy, this.mapSize], [this.topFbo, this._topBox, 0, 0, this.mapSize >> 2]].forEach(([fbo, box, x, y, size]) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, size, size);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.uniform4fv(u.uMap, box); gl.uniform2f(u.uShear, x, y);
        this._drawHand(u, arm);
      });
    }
    this._drawPaint(view, prints, version);
    if (this._washDirty) { this._drawWash(view, washes); this._washDirty = false; }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    let u = this._use('wall');
    this._light(u, view, on);
    this._bind(0, this.wall, u.uWall); this._bind(1, this.paintA, u.uA); this._bind(2, this.paintB, u.uB); this._bind(5, this.wash, u.uWash);
    gl.uniform4f(u.uScreen, view.x, -(view.y + view.h), view.w, view.h);
    gl.uniform3fv(u.uBase, this._base); gl.uniform3fv(u.uBandInk, this._band); gl.uniform3fv(u.uShade, look.shade); gl.uniform3fv(u.uSunTint, view.sunTint);
    gl.uniform1f(u.uRelief, look.relief); gl.uniform2fv(u.uSoft, look.soft || [0.6, 0.78]); gl.uniform1f(u.uNight, look.night ? 1 : 0); gl.uniform1f(u.uBand, -view.band);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!on) return;

    const eye = [view.x + view.w / 2, -(view.eye == null ? view.y + view.h / 2 : view.eye), CAMERA, 0];
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    u = this._use('hand');
    this._light(u, view, on);
    this._bind(0, this.wall, u.uWall);
    gl.uniform4fv(u.uEye, eye); gl.uniform2f(u.uHalf, view.w / 2, view.h / 2); gl.uniform2f(u.uMid, eye[0], -(view.y + view.h / 2));
    gl.uniform3fv(u.uInkA, hand.inkA); gl.uniform3fv(u.uInkB, hand.inkB); gl.uniform3fv(u.uPlaster, this._plaster); gl.uniform3fv(u.uOutline, this._outline);
    gl.uniform3fv(u.uSunTint, view.sunTint);
    gl.uniform1f(u.uFlow, hand.flow == null ? 1 : hand.flow); gl.uniform1f(u.uWet, hand.wet == null ? 1 : hand.wet);
    gl.uniform1f(u.uNight, look.night ? 1 : 0); gl.uniform1f(u.uSeed, 0.37); gl.uniform1f(u.uDip, hand.dip == null ? -0.068 : hand.dip);
    gl.uniform1fv(u.uMark, hand.marks || NO_MARKS); gl.uniform3fv(u.uMarkInk, hand.markInk || hand.inkB);
    this._drawHand(u, arm);
    if (hand.points > 0) this._drawPoints(view, hand, eye);
  };

  /** Where a world point falls on the screen, back on page pixels (y down). */
  Scene.prototype.project = function (p, view) {
    const cx = view.x + view.w / 2, cy = view.eye == null ? view.y + view.h / 2 : view.eye, k = CAMERA / (CAMERA - p[2]);
    return [cx + (p[0] - cx) * k, cy + (-p[1] - cy) * k];
  };

  Scene.prototype._drawPoints = function (view, hand, eye) {
    const gl = this.gl, buf = this.markBuf, d = buf.data, on = hand.points, unit = hand.size / 420;
    const at = this.points.map((p) => { const q = this.project(p, view); return [q[0], -q[1]]; });
    let n = 0;
    const depth = (i) => (i === 0 ? 0 : (((i - 1) % 4) + 1) / 4); // wrist first, tips last
    H.BONES.forEach(([a, b]) => {
      const k = Math.min(1, Math.max(0, on * 2.1 - depth(a) - 0.05));
      if (k <= 0) return;
      const A = at[a], B = [A[0] + (at[b][0] - A[0]) * k, A[1] + (at[b][1] - A[1]) * k];
      d.set([A[0], A[1], B[0], B[1], Math.max(2, 3.6 * unit), Math.max(1, 1.5 * unit), 1, 0], n++ * 8);
    });
    at.forEach((p, i) => {
      const k = Math.min(1, Math.max(0, (on * 2.1 - depth(i)) * 3));
      if (k <= 0) return;
      const tip = i % 4 === 0;
      d.set([p[0], p[1], p[0], p[1], (tip ? 10.5 : 8) * Math.max(0.62, unit) * k, Math.max(1.6, 2.6 * unit), 1, 0], n++ * 8);
    });
    const u = this._use('mark');
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform4f(u.uEye, eye[0], -(view.y + view.h / 2), 0, 0); gl.uniform2f(u.uHalf, view.w / 2, view.h / 2); gl.uniform1f(u.uPxr, this.scale);
    gl.uniform3fv(u.uIn, hand.pointInk || [1, 1, 1]); gl.uniform3fv(u.uRim, hand.pointRim || [0.086, 0.094, 0.169]);
    gl.bindVertexArray(buf.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 8);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.disable(gl.BLEND);
  };

  const api = { Scene: Scene, parseHand: parseHand, hex: hex, ATLAS: ATLAS, TILE_SPAN: TILE_SPAN, CAMERA: CAMERA };
  global.HO.LandingScene = api;
})(window);
