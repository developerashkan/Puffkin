import type { V2 } from '../util/math';
import { inflate, placeAnatomy, type Anatomy } from './inflate';

/**
 * Everything the 3D creature needs from its shape, as plain transferable data — built in the
 * vision worker for camera objects (no main-thread stall) or on the main thread for drawings,
 * and by the slicer for the two halves of a cut creature.
 */
export interface BodyData {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** Optional per-vertex normals (slices supply flat cap normals). */
  normals?: Float32Array;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  maxHeight: number;
  anatomy: Anatomy;
  /** Surface slope at each eye (dh/dx, dh/dy) so eyes sit flush on curved bodies. */
  eyeGrads: V2[];
  /** Index offset where the cut-face (cap) triangles start, for a second material. */
  capStart?: number;
  /** Which anatomy parts exist (a half may lack eyes, mouth, legs or arms). */
  hasMouth?: boolean;
}

export interface BodyOptions {
  holes?: V2[][];
  /** 0..1 relief from a depth map at a contour-space point (1 = nearest to the camera). */
  relief?: (x: number, y: number) => number;
  /** Cross-section that matches what the object is (see identity.ts). */
  shape?: 'cylinder' | 'slab' | 'disc' | 'round' | 'blob';
}

export function buildBody(contour: V2[], uvOf: (x: number, y: number) => [number, number], opts: BodyOptions = {}): BodyData {
  const shape = inflate(contour, { uvOf, roundness: 0.8, backScale: 0.85, profilePower: 2.6, holes: opts.holes, relief: opts.relief, shape: opts.shape });
  const anatomy = placeAnatomy(shape);
  const h = 0.02;
  const eyeGrads = anatomy.eyes.map((e) => ({
    x: (shape.heightAt(e.x + h, e.y) - shape.heightAt(e.x - h, e.y)) / (2 * h),
    y: (shape.heightAt(e.x, e.y + h) - shape.heightAt(e.x, e.y - h)) / (2 * h),
  }));
  return {
    positions: shape.positions, uvs: shape.uvs, indices: shape.indices,
    bounds: shape.bounds, maxHeight: shape.maxHeight, anatomy, eyeGrads, hasMouth: true,
  };
}

/** Transferable buffers of a BodyData (for postMessage). */
export function bodyTransfer(b: BodyData): ArrayBuffer[] {
  const out = [b.positions.buffer, b.uvs.buffer, b.indices.buffer] as ArrayBuffer[];
  if (b.normals) out.push(b.normals.buffer as ArrayBuffer);
  return out;
}
