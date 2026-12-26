import { drawingAt, type Shape } from './drawn-faces.js';

/** Swaps the picture on the bare skin of her face. The mesh stays hers, so it moves with her. */

const SKIN = 'ArtMesh31';
const WIDTH = 640;

interface Drawables { ids: string[]; vertexUvs: Float32Array[]; vertexPositions: Float32Array[]; textureIndices: Int32Array }
export interface PaintTexture { baseTexture: { resource: { source: CanvasImageSource & { width: number; height: number } }; dispose: () => void } }
interface PaintableModel {
  textures: PaintTexture[];
  internalModel: { coreModel: { _model: { drawables: Drawables } } };
}

export interface FacePainter { show: (index: number, clock?: number, eyelids?: number) => void }

/** Call right after loading, before anything has moved: the resting mesh says where the face is. */
export function createFacePainter(model: unknown, toTexture: (canvas: HTMLCanvasElement) => unknown): FacePainter | null {
  const { textures, internalModel } = model as PaintableModel;
  const mesh = internalModel?.coreModel?._model?.drawables;
  const skin = mesh?.ids.indexOf(SKIN) ?? -1;
  if (skin < 0) return null;

  const uvs = mesh.vertexUvs[skin];
  const positions = mesh.vertexPositions[skin];
  const homeTexture = mesh.textureIndices[skin];
  const homeUvs = uvs.slice();
  const range = (list: ArrayLike<number>, offset: number) => {
    let min = Infinity; let max = -Infinity;
    for (let i = offset; i < list.length; i += 2) { min = Math.min(min, list[i]); max = Math.max(max, list[i]); }
    return { min, size: max - min };
  };
  const u = range(homeUvs, 0);
  const v = range(homeUvs, 1);
  const x = range(positions, 0);
  const y = range(positions, 1);
  const sheetUvs = homeUvs.map((value, i) => (i % 2 ? (value - v.min) / v.size : (value - u.min) / u.size));
  /** A few sheets are reused for every drawing, so memory stays flat however many faces she has. */
  const sheets: { canvas: HTMLCanvasElement; texture: PaintTexture; at: number }[] = [];
  let painted = 0;
  let shown = -1;

  const paint = (slot: number, shapes: readonly Shape[]) => {
    const art = textures[homeTexture].baseTexture.resource.source;
    if (!sheets[slot]) {
      const canvas = document.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = Math.round((WIDTH * v.size * art.height) / (u.size * art.width));
      const texture = toTexture(canvas) as PaintTexture;
      sheets[slot] = { canvas, texture, at: textures.push(texture) - 1 };
    }
    const { canvas, texture } = sheets[slot];
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(
      art, u.min * art.width, (1 - v.min - v.size) * art.height, u.size * art.width, v.size * art.height,
      0, 0, canvas.width, canvas.height,
    );
    ctx.setTransform(
      canvas.width / (x.size * 1000), 0, 0, canvas.height / (y.size * 1000),
      (-x.min / x.size) * canvas.width, ((y.min + y.size) / y.size) * canvas.height,
    );
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'source-atop';
    for (const shape of shapes) {
      const path = new Path2D(shape.d);
      ctx.globalAlpha = shape.alpha ?? 1;
      if (shape.fill) { ctx.fillStyle = shape.fill; ctx.fill(path); }
      if (shape.line) { ctx.strokeStyle = shape.line; ctx.lineWidth = shape.width ?? 4; ctx.stroke(path); }
    }
    ctx.globalCompositeOperation = 'source-over';
    texture.baseTexture.dispose(); // Forgets the uploaded copy; the model uploads the new one when it draws.
  };

  return {
    show: (index, clock = 0, eyelids = 1) => {
      const drawing = drawingAt(index);
      let next = homeTexture;
      if (drawing) {
        const { frames, ms = 1, blink } = drawing;
        if (painted !== index) {
          [...frames, ...(blink ? [blink] : [])].forEach((shapes, slot) => paint(slot, shapes));
          painted = index;
        }
        const slot = blink && eyelids < 0.4 ? frames.length : Math.floor(clock / ms) % frames.length;
        next = sheets[slot].at;
      }
      if (next === shown) return;
      if ((next === homeTexture) !== (shown === homeTexture) || shown < 0) uvs.set(drawing ? sheetUvs : homeUvs);
      mesh.textureIndices[skin] = next;
      shown = next;
    },
  };
}
