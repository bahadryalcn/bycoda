import type { LiveBackgroundPalette, LiveSignal } from "./types";
import { FULLSCREEN_VERTEX, THREAD_COUNT, THREAD_SEGMENTS } from "./shaders/common";
import { DARK_VEIL_FRAGMENT } from "./shaders/darkVeil";
import { FLOATING_LINES_FRAGMENT } from "./shaders/floatingLines";
import { SILK_FRAGMENT } from "./shaders/silk";
import { AURORA_FRAGMENT } from "./shaders/softAurora";
import { THREAD_FRAGMENT, THREAD_VERTEX } from "./shaders/threads";

/** Integrated product artwork. See CREDITS.md and vendor/background-artwork/LICENSE.md.
 * The Threads Perlin field and the trained DarkVeil CPPN are retained verbatim; the silk
 * folds, aurora curtains and floating ribbons are re-drawn for a calm ambient pane. React,
 * interaction listeners, framebuffer passes and bloom are intentionally absent. */

export type ShaderSurfaceKind = "threads" | "silk" | "dark-veil" | "soft-aurora" | "floating-lines";
export type ShaderSurface = {
  resize(width: number, height: number, ratio: number): void;
  draw(time: number, delta: number, signal: LiveSignal): void;
  dispose(): void;
};

const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1200;
const MAX_DPR = 1.25;

const FRAGMENT_SHADERS: Record<ShaderSurfaceKind, string> = {
  threads: THREAD_FRAGMENT,
  silk: SILK_FRAGMENT,
  "dark-veil": DARK_VEIL_FRAGMENT,
  "soft-aurora": AURORA_FRAGMENT,
  "floating-lines": FLOATING_LINES_FRAGMENT,
};

/** CSS resolves palette tokens before this call. A single tiny CPU canvas also
 * accepts computed oklch()/color() values without a home-grown CSS color parser. */
function rgb(color: string, probe: CanvasRenderingContext2D): [number, number, number] {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const data = probe.getImageData(0, 0, 1, 1).data;
  return [data[0]! / 255, data[1]! / 255, data[2]! / 255];
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

export function createShaderSurface(
  kind: ShaderSurfaceKind,
  canvas: HTMLCanvasElement,
  palette: LiveBackgroundPalette,
): ShaderSurface | null {
  let gl: WebGL2RenderingContext | null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
    });
  } catch {
    return null;
  }
  if (!gl) return null;
  const probeCanvas = document.createElement("canvas");
  probeCanvas.width = probeCanvas.height = 1;
  const probe = probeCanvas.getContext("2d", { willReadFrequently: true });
  if (!probe) return null;
  const content = rgb(palette.content, probe);
  const accent = rgb(palette.accent, probe);
  probeCanvas.width = probeCanvas.height = 0;

  const vertex = compile(
    gl,
    gl.VERTEX_SHADER,
    kind === "threads" ? THREAD_VERTEX : FULLSCREEN_VERTEX,
  );
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADERS[kind]);
  const program = vertex && fragment ? gl.createProgram() : null;
  if (!vertex || !fragment || !program) {
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "aPoint");
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  const buffer = gl.createBuffer();
  const vao = gl.createVertexArray();
  if (!buffer || !vao) {
    if (buffer) gl.deleteBuffer(buffer);
    if (vao) gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
    return null;
  }
  let vertices: Float32Array;
  if (kind === "threads") {
    vertices = new Float32Array((THREAD_SEGMENTS + 1) * 4);
    for (let i = 0; i <= THREAD_SEGMENTS; i++) {
      vertices.set([i / THREAD_SEGMENTS, -1, i / THREAD_SEGMENTS, 1], i * 4);
    }
  } else vertices = new Float32Array([-1, -1, 3, -1, -1, 3]);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  const uniforms = {
    resolution: gl.getUniformLocation(program, "uResolution"),
    time: gl.getUniformLocation(program, "uTime"),
    presence: gl.getUniformLocation(program, "uPresence"),
    energy: gl.getUniformLocation(program, "uEnergy"),
    content: gl.getUniformLocation(program, "uContent"),
    accent: gl.getUniformLocation(program, "uAccent"),
  };
  const vertexCount = vertices.length / 2;
  let disposed = false;
  let activityTime = 0;
  return {
    resize(width, height, ratio) {
      if (disposed) return;
      const w = Math.max(0, Number.isFinite(width) ? width : 0);
      const h = Math.max(0, Number.isFinite(height) ? height : 0);
      const dpr = Math.max(0.1, Math.min(MAX_DPR, Number.isFinite(ratio) ? ratio : 1));
      // The trained CPPN performs substantially more arithmetic per fragment.
      // Its soft veils tolerate a smaller backing store than fine line artwork.
      const widthCap = kind === "dark-veil" ? MAX_WIDTH / 2 : MAX_WIDTH;
      const heightCap = kind === "dark-veil" ? MAX_HEIGHT / 2 : MAX_HEIGHT;
      const scale = Math.min(dpr, widthCap / Math.max(1, w), heightCap / Math.max(1, h));
      const nextWidth = Math.max(1, Math.round(w * scale));
      const nextHeight = Math.max(1, Math.round(h * scale));
      if (canvas.width !== nextWidth) canvas.width = nextWidth;
      if (canvas.height !== nextHeight) canvas.height = nextHeight;
      gl.viewport(0, 0, nextWidth, nextHeight);
    },
    draw(time, delta, signal) {
      if (disposed || gl.isContextLost()) return;
      const presence = Math.max(0, Math.min(1, signal.presence));
      const energy = Math.max(0, Math.min(1, signal.energy ?? 0));
      activityTime += Math.max(0, Math.min(0.1, delta)) * (presence + energy * 0.8);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniforms.resolution, canvas.width, canvas.height);
      gl.uniform1f(uniforms.time, time * (kind === "threads" ? 0.6 : 0.4) + activityTime * 0.7);
      gl.uniform1f(uniforms.presence, presence);
      gl.uniform1f(uniforms.energy, energy);
      gl.uniform3fv(uniforms.content, content);
      gl.uniform3fv(uniforms.accent, accent);
      if (kind === "threads")
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, vertexCount, THREAD_COUNT);
      else gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
      gl.bindVertexArray(null);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
    },
  };
}
