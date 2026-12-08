// FILE: renderer.js
// Purpose: Runs in a headless browser page for generate-synbot-mascots.ts. Turns a mascot
//          outline into a soft 3D body (velvet with a little felt grain) and returns it as WebP.
//          It runs once per image at generation time; the app only ships the images.
// Layer: Build tooling (browser side)
// Exports: window.bakeMascot({ shape, tone, size }) -> data URL

function rgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

(() => {
  const OUTLINES = window.OUTLINES;
  const N = 320; // distance-field resolution
  const RANGE = 1.2; // the field covers [-RANGE, RANGE] in body units

  // ---- 1. outline -> distance field (exact Euclidean, Felzenszwalb) ----
  function edt1(f, n) {
    const d = new Float32Array(n);
    const v = new Int32Array(n);
    const z = new Float32Array(n + 1);
    let k = 0;
    v[0] = 0;
    z[0] = -1e20;
    z[1] = 1e20;
    for (let q = 1; q < n; q++) {
      let s;
      do {
        const r = v[k];
        s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
        if (s <= z[k]) k--;
        else break;
      } while (k >= 0);
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = 1e20;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const r = v[k];
      d[q] = (q - r) * (q - r) + f[r];
    }
    return d;
  }
  function edt(mask) {
    const g = new Float32Array(N * N);
    const col = new Float32Array(N);
    for (let i = 0; i < N * N; i++) g[i] = mask[i] ? 0 : 1e20;
    for (let x = 0; x < N; x++) {
      for (let y = 0; y < N; y++) col[y] = g[y * N + x];
      const r = edt1(col, N);
      for (let y = 0; y < N; y++) g[y * N + x] = r[y];
    }
    for (let y = 0; y < N; y++) g.set(edt1(g.subarray(y * N, y * N + N), N), y * N);
    for (let i = 0; i < N * N; i++) g[i] = Math.sqrt(g[i]);
    return g;
  }
  function blur(a, r) {
    const t = new Float32Array(N * N);
    const o = new Float32Array(N * N);
    const at = (src, i) => src[Math.min(N - 1, Math.max(0, i))];
    for (let pass = 0; pass < 3; pass++) {
      const src = pass ? o : a;
      for (let y = 0; y < N; y++) {
        const row = src.subarray(y * N, y * N + N);
        let s = 0;
        for (let x = -r; x <= r; x++) s += at(row, x);
        for (let x = 0; x < N; x++) {
          t[y * N + x] = s / (2 * r + 1);
          s += at(row, x + r + 1) - at(row, x - r);
        }
      }
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let y = -r; y <= r; y++) s += t[Math.min(N - 1, Math.max(0, y)) * N + x];
        for (let y = 0; y < N; y++) {
          o[y * N + x] = s / (2 * r + 1);
          s += t[Math.min(N - 1, y + r + 1) * N + x] - t[Math.max(0, y - r) * N + x];
        }
      }
    }
    return o;
  }
  function field(shape) {
    const outline = OUTLINES[shape];
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = N;
    const ctx = canvas.getContext("2d");
    const k = (outline.fit / 50 / (2 * RANGE)) * N;
    ctx.setTransform(k, 0, 0, k, N / 2 - 50 * k, N / 2 - 50 * k);
    ctx.fill(new Path2D(outline.path));
    const alpha = ctx.getImageData(0, 0, N, N).data;
    const inside = new Uint8Array(N * N);
    const outside = new Uint8Array(N * N);
    for (let i = 0; i < N * N; i++) {
      inside[i] = alpha[i * 4 + 3] > 127 ? 1 : 0;
      outside[i] = 1 - inside[i];
    }
    const dOut = edt(inside);
    const dIn = edt(outside);
    const px = (2 * RANGE) / N;
    const sdf = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) sdf[i] = (dOut[i] - dIn[i] + (inside[i] ? 0.5 : -0.5)) * px;
    const smooth = blur(sdf, 1);
    const bulge = blur(sdf, 22); // a heavily blurred field shapes the pillow's dome
    const rg = new Float32Array(N * N * 2);
    for (let i = 0; i < N * N; i++) {
      rg[i * 2] = smooth[i];
      rg[i * 2 + 1] = bulge[i];
    }
    return rg;
  }

  // ---- 2. the shader: pillow volume, velvet sheen, a little felt grain ----
  const glCanvas = document.createElement("canvas");
  const gl = glCanvas.getContext("webgl2", {
    premultipliedAlpha: true,
    alpha: true,
    antialias: false,
    preserveDrawingBuffer: true,
  });
  const VS = `#version 300 es
in vec2 a;out vec2 uv;void main(){uv=a;gl_Position=vec4(a,0,1);}`;
  const FS = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;
uniform sampler2D F;uniform vec3 C;
const float RANGE=${RANGE.toFixed(2)};
vec2 fld(vec2 w){vec2 t=vec2((w.x+RANGE)/(2.*RANGE),(RANGE-w.y)/(2.*RANGE));vec2 v=texture(F,clamp(t,0.,1.)).rg;
  vec2 q=abs(w)-RANGE*.98;return v+vec2(length(max(q,0.)));}
float map(vec3 p){
  vec2 f=fld(p.xy);
  float deep=clamp(-f.y/.75,0.,1.);
  float h=.16+.36*(1.-pow(1.-deep,2.2));
  float r=.2;
  vec2 q=vec2(f.x+r,abs(p.z)-h+r);
  return min(max(q.x,q.y),0.)+length(max(q,0.))-r;
}
vec3 nrm(vec3 p){const vec2 e=vec2(.004,-.004);return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));}
float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vnoise(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
 return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm(vec3 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*vnoise(p);p=p*2.03+vec3(1.7,9.2,3.1);a*=.5;}return s;}
vec3 bumpN(vec3 n,vec3 p,float freq,float amp){const float e=.0025;
 float b=fbm(p*freq);vec3 g=vec3(fbm((p+vec3(e,0,0))*freq)-b,fbm((p+vec3(0,e,0))*freq)-b,fbm((p+vec3(0,0,e))*freq)-b)/e;
 g-=n*dot(g,n);return normalize(n-amp*g/freq);}
vec3 lin(vec3 c){return pow(c,vec3(2.2));}
void main(){
  vec2 w=(uv-vec2(0.,-${(window.FIGURE.drop / 50).toFixed(4)}))/${window.FIGURE.scale.toFixed(4)};
  vec3 ro=vec3(w,2.),rd=vec3(0,0,-1);
  float t=0.;bool hit=false;vec3 p;
  for(int i=0;i<96;i++){p=ro+rd*t;float d=map(p);if(d<.0008){hit=true;break;}t+=d*.6;if(t>4.)break;}
  if(!hit){o=vec4(0);return;}
  vec3 n0=nrm(p),v=-rd;
  vec3 n=bumpN(bumpN(n0,p,14.,.08),p,95.,.17);
  vec3 base=lin(C)*(1.+.05*(fbm(p*70.)-.5)*2.);
  vec3 L=normalize(vec3(-.55,.72,.62)),F2=normalize(vec3(.8,.05,.45));
  float wrap=.55;
  float dk=max(0.,(dot(n,L)+wrap)/(1.+wrap));
  float df=max(0.,dot(n,F2))*.28;
  float ao=0.;for(int i=1;i<=4;i++){float hh=.05*float(i);ao+=(hh-map(p+n0*hh))/hh;}ao=clamp(1.-ao*.22,0.,1.);
  vec3 amb=mix(base*.55+.08,vec3(1.,1.,1.02),n.y*.5+.5)*.34;
  vec3 shadowTint=pow(base,vec3(1.35))*1.05;
  vec3 col=base*(dk*vec3(1.,.97,.93)*1.02+df*vec3(.85,.9,1.))+shadowTint*(1.-dk)*.30+base*amb;
  col*=mix(.55,1.,ao);
  float s=pow(1.-max(dot(n,v),0.),2.2)*.55;
  col=col*(1.-s*.35)+mix(base,vec3(1.),.45)*s*(.6+.4*dk);
  col=col/(1.+col*.08);
  o=vec4(pow(col,vec3(1./2.2)),1.);
}`;
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  }
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const colorUniform = gl.getUniformLocation(program, "C");
  const textures = new Map();
  function texture(shape) {
    if (textures.has(shape)) return textures.get(shape);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, N, N, 0, gl.RG, gl.FLOAT, field(shape));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    textures.set(shape, tex);
    return tex;
  }
  // ---- 3. render supersampled, halve down for clean edges, encode ----
  window.bakeMascot = ({ shape, tone, size }) => {
    const big = size * 3;
    glCanvas.width = glCanvas.height = big;
    gl.viewport(0, 0, big, big);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindTexture(gl.TEXTURE_2D, texture(shape));
    gl.uniform3fv(colorUniform, rgb(tone));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    let source = glCanvas;
    let side = big;
    while (side / 2 >= size) {
      const step = document.createElement("canvas");
      step.width = step.height = Math.max(size, Math.round(side / 2));
      const ctx = step.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, 0, 0, step.width, step.height);
      source = step;
      side = step.width;
    }
    const out = document.createElement("canvas");
    out.width = out.height = size;
    const ctx = out.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, size, size);
    return out.toDataURL("image/webp", 0.9);
  };
})();
