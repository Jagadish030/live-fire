/* Phone sensors: GPS position, compass heading of the back camera, "pointing at the floor",
   and turn rate (for weapon sway). Works on Android Chrome; iPhone asks for motion permission. */

const D2R = Math.PI / 180;

export class Sensors {
  constructor() {
    this.fix = null; this.geoErr = null; this.watch = null;
    this.heading = null; this.floor = 0; this.rate = { x: 0, y: 0 }; this.tilt = 0;
    this.onFix = null; this.motionOk = false; this.absolute = false;
    this._ori = (e) => this.orient(e, false);
    this._abs = (e) => this.orient(e, true);
    this._mot = (e) => { const r = e.rotationRate; if (r) { this.rate.x = r.beta || 0; this.rate.y = r.alpha || 0; } };
  }
  /** Must be called from a tap (iPhone needs it for the permission prompt). */
  async enableMotion() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission(); if (r !== 'granted') return false;
      }
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') { try { await DeviceMotionEvent.requestPermission(); } catch (e) { /* ignore */ } }
    } catch (e) { /* not a tap, or refused */ }
    addEventListener('deviceorientationabsolute', this._abs);
    addEventListener('deviceorientation', this._ori);
    addEventListener('devicemotion', this._mot);
    this.motionOk = true;
    return true;
  }
  orient(e, abs) {
    if (e.alpha == null && e.beta == null) return;
    if (!abs && this.absolute) { this.tiltFrom(e); return; } // prefer the absolute (compass) stream when the phone has one
    if (abs) this.absolute = true;
    let alpha = e.alpha || 0;
    if (!abs && typeof e.webkitCompassHeading === 'number') alpha = 360 - e.webkitCompassHeading; // iPhone
    else if (!abs && !e.absolute) { this.tiltFrom(e); return; } // relative only: no compass
    const b = (e.beta || 0) * D2R, g = (e.gamma || 0) * D2R, a = alpha * D2R;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    // direction the back camera looks = -(third column of the device rotation matrix)
    const X = -(cG * sA * sB + cA * sG), Y = -(sA * sG - cA * cG * sB);
    if (Math.hypot(X, Y) > 0.25) this.heading = (Math.atan2(X, Y) / D2R + 360) % 360;
    this.tiltFrom(e);
  }
  tiltFrom(e) {
    const b = (e.beta || 0) * D2R, g = (e.gamma || 0) * D2R;
    this.floor = Math.cos(b) * Math.cos(g); // 1 = back camera points straight at the floor
  }

  startGPS() {
    if (!('geolocation' in navigator)) { this.geoErr = 'unsupported'; return; }
    if (this.watch != null) return;
    this.watch = navigator.geolocation.watchPosition((p) => {
      this.geoErr = null;
      this.fix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
      this.onFix && this.onFix(this.fix);
    }, (e) => { this.geoErr = e.code === 1 ? 'denied' : e.code === 2 ? 'unavailable' : 'timeout'; }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
  }
  stopGPS() { if (this.watch != null) navigator.geolocation.clearWatch(this.watch); this.watch = null; this.fix = null; }
  /** Quality words for the GPS accuracy (metres). */
  static quality(acc) { if (acc == null) return 'none'; if (acc <= 8) return 'great'; if (acc <= 16) return 'good'; if (acc <= 30) return 'weak'; return 'poor'; }
}
