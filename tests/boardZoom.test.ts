import { describe, expect, it } from 'vitest';
import {
  computeAnchoredScroll,
  computeFitZoom,
  computeFollowScroll,
  computeNaturalBoardWidth,
  computeTileCenterScroll,
  computeViewportHeight,
  DEFAULT_MOBILE_MIN_ZOOM,
  getDefaultZoomState,
  MAX_BOARD_ZOOM,
  MIN_FIT_ZOOM,
  stepMomentumVelocity,
  stepZoomAnimation,
  stepZoomPreset,
  ZOOMED_OUT_THRESHOLD,
} from '../src/ui/boardZoom';

describe('boardZoom math helpers', () => {
  it('computes natural pixel widths matching the 104px CSS grid columns', () => {
    // 11 * 104 + 10 * 6 + 22 = 1226
    expect(computeNaturalBoardWidth(11)).toBe(1226);
    // 16 * 104 + 15 * 6 + 22 = 1776
    expect(computeNaturalBoardWidth(16)).toBe(1776);
  });

  it('computes Fit zoom clamped between MIN_FIT_ZOOM and 1.0', () => {
    // Phone width (~390px) fitting an 11-column stage -> ~0.318
    const phone11 = computeFitZoom(390, computeNaturalBoardWidth(11));
    expect(phone11).toBeCloseTo(390 / 1226, 2);

    // Wide desktop (1400px) fitting an 11-column stage caps at 1.0 (never auto-upscales)
    expect(computeFitZoom(1400, computeNaturalBoardWidth(11))).toBe(1);

    // Narrow mobile fitting a 16-column stage floors cleanly at MIN_FIT_ZOOM
    expect(computeFitZoom(320, computeNaturalBoardWidth(16))).toBe(MIN_FIT_ZOOM);
  });

  it('steps cleanly across presets and honors Fit as minimum floor', () => {
    expect(stepZoomPreset(1, 'out')).toBe(0.9);
    expect(stepZoomPreset(0.9, 'in')).toBe(1);
    expect(stepZoomPreset(0.45, 'out', 0.35)).toBe(0.35);
    expect(stepZoomPreset(1, 'out', 1)).toBe(1);
    expect(stepZoomPreset(1.5, 'in')).toBe(MAX_BOARD_ZOOM);
  });

  it('keeps visible tiles stationary during smart follow and only scrolls near/outside edges', () => {
    // Tile at x=200..304 at 1.0x is safely inside viewport [100..500] -> keeps currentScroll=100
    expect(computeFollowScroll(100, 200, 104, 1, 400, 1226, true)).toBe(100);
    // Tile near right edge x=450..554 triggers recentering clamped to [0..826]
    expect(computeFollowScroll(100, 450, 104, 1, 400, 1226, true)).toBe(302);
    // Content fitting in viewport stays 0
    expect(computeFollowScroll(50, 200, 104, 0.3, 400, 380, true)).toBe(0);
  });

  it('preserves cursor/pinch anchor position and centers active tiles when zoomed', () => {
    // Anchor at x=200 with scrollLeft=100 -> layout point is 300 at 1.0x; at 0.5x it sits at 150, clamped >= 0
    expect(computeAnchoredScroll(100, 200, 1, 0.5)).toBe(0);
    expect(computeAnchoredScroll(400, 200, 1, 0.5)).toBe(100);
    expect(computeAnchoredScroll(100, 200, 1, 1.5)).toBe(250);
    expect(computeAnchoredScroll(100, 200, 1, 1.5, 180)).toBe(180);

    // Tile center at 500px + 50px = 550px scaled by 0.6x = 330px in 400px viewport -> scroll = 130px
    expect(computeTileCenterScroll(500, 100, 0.6, 400)).toBe(130);

    // Clamped strictly to map edges: top/left clamps at 0, ground-floor / bottom clamps at contentSize - viewportSize
    expect(computeTileCenterScroll(10, 104, 1, 400, 900)).toBe(0);
    expect(computeTileCenterScroll(240, 114, 1.5, 320, 560)).toBe(240);
    // When scaled content fits within viewport, scroll stays strictly 0
    expect(computeTileCenterScroll(240, 114, 0.7, 320, 260)).toBe(0);
  });

  it('decays flick momentum independently of frame rate', () => {
    const oneSlowFrame = stepMomentumVelocity(2.0, 33.34);
    const twoFastFrames = stepMomentumVelocity(stepMomentumVelocity(2.0, 16.67), 16.67);
    expect(oneSlowFrame).toBeCloseTo(twoFastFrames, 5);
    expect(stepMomentumVelocity(1.0, 0)).toBe(1.0);
    expect(stepMomentumVelocity(1.0, 500)).toBeLessThan(0.1);
  });

  it('eases zoom smoothly across frame rates and snaps within threshold', () => {
    const oneSlowStep = stepZoomAnimation(1.0, 1.5, 33.34);
    const twoFastSteps = stepZoomAnimation(stepZoomAnimation(1.0, 1.5, 16.67), 1.5, 16.67);
    // Exponential curve converges consistently across frame steps
    expect(oneSlowStep).toBeCloseTo(twoFastSteps, 4);
    expect(stepZoomAnimation(1.499, 1.5, 16.67)).toBe(1.5);
    expect(stepZoomAnimation(1.0, 1.5, 0)).toBe(1.5);
  });

  it('starts mobile viewports at DEFAULT_MOBILE_MIN_ZOOM instead of ultra-small Fit', () => {
    expect(DEFAULT_MOBILE_MIN_ZOOM).toBeGreaterThan(ZOOMED_OUT_THRESHOLD);
    expect(getDefaultZoomState(390)).toEqual({ mode: 'manual', scale: DEFAULT_MOBILE_MIN_ZOOM });
    expect(getDefaultZoomState(767)).toEqual({ mode: 'manual', scale: DEFAULT_MOBILE_MIN_ZOOM });
    expect(getDefaultZoomState(768)).toEqual({ mode: 'manual', scale: 1 });
    expect(getDefaultZoomState(1440)).toEqual({ mode: 'manual', scale: 1 });
  });

  it('keeps viewport vertical height stable and capped by screen size across zoom levels', () => {
    expect(computeViewportHeight(0, 844, 390)).toBe(0);
    // Desktop caps tall boards at 65% of window height and fits shorter boards exactly
    expect(computeViewportHeight(720, 900, 1440)).toBe(585);
    expect(computeViewportHeight(360, 900, 1440)).toBe(360);
    // Mobile caps tall boards at 56% of window height while keeping 3-floor boards unclipped
    expect(computeViewportHeight(720, 844, 390)).toBe(473);
    expect(computeViewportHeight(360, 844, 390)).toBe(360);
  });
});
