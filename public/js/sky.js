// Latar peta orbit: bintang, kabut tipis, dan matahari (proyek) dengan permukaan plasma
// yang bergerak dan korona, digambar dengan shader WebGL. Tanpa WebGL, CSS yang dipakai.
const VERT = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;
const FRAG = `
precision highp float;
uniform vec2 uRes; uniform float uT; uniform vec2 uC; uniform float uR; uniform float uLive; uniform float uFlare;
float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float h3(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
float n3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm(vec3 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n3(p);p*=2.03;a*=.5;}return v;}
float fbm3(vec3 p){float v=0.,a=.5;for(int i=0;i<3;i++){v+=a*n3(p);p*=2.1;a*=.5;}return v;}
void main(){
  vec2 fc=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);
  vec2 d=(fc-uC)/uR; float r=length(d);
  vec2 uv=fc/uRes.y;
  vec3 bg=vec3(.028,.024,.02);
  bg+=vec3(.11,.07,.035)*pow(fbm3(vec3(uv*1.6,uT*.006)),2.6);
  vec2 g=floor(fc/2.5); float s=h2(g);
  if(s>.9965){float tw=.55+.45*sin(uT*1.3+s*91.);bg+=vec3(.95,.9,.8)*tw*(s-.9965)*170.;}
  vec3 col=bg;
  if(r<2.8){
    float ang=atan(d.y,d.x);
    float ray=fbm3(vec3(cos(ang)*2.6,sin(ang)*2.6,uT*.12+r*.6));
    float o=max(r-1.,0.);
    float glow=exp(-o*(2.6-uFlare*.9))*(.45+.75*ray)*(.85+.25*uLive+.9*uFlare);
    col+=vec3(1.,.5,.14)*glow*.6+vec3(1.,.78,.45)*exp(-o*16.)*.7;
  }
  if(r<1.){
    float z=sqrt(1.-r*r); vec3 n=vec3(d.x,-d.y,z);
    float a=uT*.04; vec3 p=vec3(n.x*cos(a)-n.z*sin(a),n.y,n.x*sin(a)+n.z*cos(a));
    float gran=fbm(p*7.+vec3(0.,0.,uT*.09));
    float cells=fbm(p*2.4-vec3(uT*.025));
    float t=clamp(gran*.75+cells*.55-.12,0.,1.);
    vec3 c=mix(vec3(.55,.16,.02),vec3(1.,.55,.13),smoothstep(.2,.55,t));
    c=mix(c,vec3(1.,.92,.68),smoothstep(.55,.82,t));
    c*=(.35+.85*pow(z,.5))*(1.+.35*uFlare);
    c+=vec3(1.,.6,.2)*pow(1.-z,3.)*.35;
    float e=smoothstep(1.,1.-2.2/uR,r);
    col=mix(col,c,e);
  }
  col=1.-exp(-col*1.25);
  gl_FragColor=vec4(col,1.);
}`;

export function createSky(canvas) {
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT);
  const fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n) => gl.getUniformLocation(prog, n);
  const U = { res: u('uRes'), t: u('uT'), c: u('uC'), r: u('uR'), live: u('uLive'), flare: u('uFlare') };

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let live = 0;
  let flare = 0;
  let lastT = 0;
  let raf = 0;
  let lastDraw = 0;
  const t0 = performance.now();
  let visible = true;

  function size() {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w, h };
  }

  function draw(now) {
    const { w, h } = size();
    if (!w || !h) return;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(U.res, w, h);
    gl.uniform1f(U.t, reduced.matches ? 12 : (now - t0) / 1000);
    gl.uniform2f(U.c, w / 2, h / 2);
    gl.uniform1f(U.r, Math.min(w, h) * 0.085);
    const dt = lastT ? (now - lastT) / 1000 : 0;
    lastT = now;
    flare = Math.max(0, flare - dt * 1.6);
    gl.uniform1f(U.live, live);
    gl.uniform1f(U.flare, flare);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function loop(now) {
    raf = 0;
    if (!visible || document.hidden || !canvas.isConnected) return;
    if (now - lastDraw > 33) {
      lastDraw = now;
      draw(now);
    }
    if (!reduced.matches) raf = requestAnimationFrame(loop);
  }
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(loop);
  };

  new ResizeObserver(() => draw(performance.now())).observe(canvas);
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) kick();
  }).observe(canvas);
  document.addEventListener('visibilitychange', kick);
  kick();

  return {
    flare() {
      flare = Math.min(1, flare + 0.8);
      kick();
    },
    setLive(v) {
      live = v ? 1 : 0;
      kick();
    },
  };
}
