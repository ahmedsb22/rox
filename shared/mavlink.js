/**
 * Minimal, dependency-free MAVLink v2 codec.
 *
 * Kestrel already speaks PX4 over uXRCE-DDS/ROS 2. This module adds a *direct*
 * MAVLink path (serial/TCP/UDP) for real aircraft and for hardware-in-the-loop
 * benches that do not run the ROS 2 gateway. Only the message subset the GCS
 * needs is implemented, but the framing, CRC and field ordering follow the
 * MAVLink v2 specification so it interoperates with PX4 and QGroundControl.
 *
 * Wire field order is significant: MAVLink sorts fields by descending type size
 * (stable within a size). The tables below are written in wire order already.
 */

export const MAVLINK_V2_MAGIC = 0xfd;
export const MAVLINK_V2_HEADER_LEN = 10;
export const MAVLINK_V2_OVERHEAD = 12; // magic + header + checksum + signature(optional)

/** X25 CRC used by MAVLink (poly 0x1021, init 0xffff). */
export function crcX25(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i += 1) {
    let tmp = bytes[i] ^ (crc & 0xff);
    tmp ^= (tmp & 0xf) << 4;
    crc = ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
  }
  return crc & 0xffff;
}

/**
 * Message specifications in wire order.
 * type: "u8"|"u16"|"u32"|"u64"|"i8"|"i16"|"i32"|"i64"|"f32"|"f64"
 * `order` is the XML declaration order, used only for documentation.
 */
export const MESSAGES = {
  HEARTBEAT: {
    id: 0,
    crcExtra: 50,
    fields: [
      ["custom_mode", "u32"],
      ["type", "u8"],
      ["autopilot", "u8"],
      ["base_mode", "u8"],
      ["system_status", "u8"],
      ["mavlink_version", "u8"],
    ],
  },
  SYS_STATUS: {
    id: 1,
    crcExtra: 124,
    fields: [
      ["load", "u16"],
      ["voltage_battery", "u16"],
      ["current_battery", "i16"],
      ["battery_remaining", "i8"],
      ["errors_count", "u16"],
      ["errors_comm", "u16"],
      ["errors_control", "u16"],
    ],
  },
  GPS_RAW_INT: {
    id: 24,
    crcExtra: 24,
    fields: [
      ["time_usec", "u64"],
      ["lat", "i32"],
      ["lon", "i32"],
      ["alt", "i32"],
      ["eph", "u16"],
      ["epv", "u16"],
      ["vel", "u16"],
      ["cog", "u16"],
      ["fix_type", "u8"],
      ["satellites_visible", "u8"],
    ],
  },
  ATTITUDE: {
    id: 30,
    crcExtra: 39,
    fields: [
      ["time_boot_ms", "u32"],
      ["roll", "f32"],
      ["pitch", "f32"],
      ["yaw", "f32"],
      ["rollspeed", "f32"],
      ["pitchspeed", "f32"],
      ["yawspeed", "f32"],
    ],
  },
  LOCAL_POSITION_NED: {
    id: 32,
    crcExtra: 185,
    fields: [
      ["time_boot_ms", "u32"],
      ["x", "f32"],
      ["y", "f32"],
      ["z", "f32"],
      ["vx", "f32"],
      ["vy", "f32"],
      ["vz", "f32"],
    ],
  },
  GLOBAL_POSITION_INT: {
    id: 33,
    crcExtra: 104,
    fields: [
      ["time_boot_ms", "u32"],
      ["lat", "i32"],
      ["lon", "i32"],
      ["alt", "i32"],
      ["relative_alt", "i32"],
      ["vx", "i16"],
      ["vy", "i16"],
      ["vz", "i16"],
      ["hdg", "u16"],
    ],
  },
  MISSION_ITEM: {
    id: 39,
    crcExtra: 254,
    fields: [
      ["param1", "f32"],
      ["param2", "f32"],
      ["param3", "f32"],
      ["param4", "f32"],
      ["x", "i32"],
      ["y", "i32"],
      ["z", "f32"],
      ["seq", "u16"],
      ["command", "u16"],
      ["target_system", "u8"],
      ["target_component", "u8"],
      ["frame", "u8"],
      ["current", "u8"],
      ["autocontinue", "u8"],
    ],
  },
  MISSION_ITEM_INT: {
    id: 73,
    crcExtra: 38,
    fields: [
      ["param1", "f32"],
      ["param2", "f32"],
      ["param3", "f32"],
      ["param4", "f32"],
      ["x", "i32"],
      ["y", "i32"],
      ["z", "f32"],
      ["seq", "u16"],
      ["command", "u16"],
      ["target_system", "u8"],
      ["target_component", "u8"],
      ["frame", "u8"],
      ["current", "u8"],
      ["autocontinue", "u8"],
    ],
  },
  MISSION_COUNT: {
    id: 44,
    crcExtra: 221,
    fields: [
      ["count", "u16"],
      ["target_system", "u8"],
      ["target_component", "u8"],
    ],
  },
  SET_GPS_GLOBAL_ORIGIN: {
    id: 48,
    crcExtra: 41,
    fields: [
      ["time_last_sent", "u64"],
      ["latitude", "i32"],
      ["longitude", "i32"],
      ["altitude", "i32"],
      ["target_system", "u8"],
    ],
  },
  GPS_GLOBAL_ORIGIN: {
    id: 49,
    crcExtra: 39,
    fields: [
      ["time_last_sent", "u64"],
      ["latitude", "i32"],
      ["longitude", "i32"],
      ["altitude", "i32"],
    ],
  },
  COMMAND_LONG: {
    id: 76,
    crcExtra: 152,
    fields: [
      ["param1", "f32"],
      ["param2", "f32"],
      ["param3", "f32"],
      ["param4", "f32"],
      ["param5", "f32"],
      ["param6", "f32"],
      ["param7", "f32"],
      ["command", "u16"],
      ["target_system", "u8"],
      ["target_component", "u8"],
      ["confirmation", "u8"],
    ],
  },
  COMMAND_ACK: {
    id: 77,
    crcExtra: 143,
    fields: [
      ["result", "u8"],
      ["command", "u16"],
      ["progress", "u8"],
      ["result_param2", "i32"],
      ["target_system", "u8"],
      ["target_component", "u8"],
    ],
  },
  VFR_HUD: {
    id: 74,
    crcExtra: 20,
    fields: [
      ["airspeed", "f32"],
      ["groundspeed", "f32"],
      ["alt", "f32"],
      ["climb", "f32"],
      ["heading", "i16"],
      ["throttle", "u16"],
    ],
  },
  BATTERY_STATUS: {
    id: 147,
    crcExtra: 154,
    fields: [
      ["current_consumed", "i32"],
      ["energy_consumed", "i32"],
      ["temperature", "i16"],
      ["voltage", "u16"],
      ["current_battery", "i16"],
      ["id", "u8"],
      ["battery_remaining", "i8"],
    ],
  },
};

export const MESSAGE_BY_ID = Object.fromEntries(
  Object.entries(MESSAGES).map(([name, spec]) => [spec.id, { name, ...spec }]),
);

const TYPE = {
  u8: { size: 1, get: (b, o) => b.readUInt8(o), set: (b, o, v) => b.writeUInt8(v & 0xff, o) },
  i8: { size: 1, get: (b, o) => b.readInt8(o), set: (b, o, v) => b.writeInt8(v, o) },
  u16: { size: 2, get: (b, o) => b.readUInt16LE(o), set: (b, o, v) => b.writeUInt16LE(v & 0xffff, o) },
  i16: { size: 2, get: (b, o) => b.readInt16LE(o), set: (b, o, v) => b.writeInt16LE(v, o) },
  u32: { size: 4, get: (b, o) => b.readUInt32LE(o), set: (b, o, v) => b.writeUInt32LE(v >>> 0, o) },
  i32: { size: 4, get: (b, o) => b.readInt32LE(o), set: (b, o, v) => b.writeInt32LE(v, o) },
  u64: { size: 8, get: (b, o) => Number(b.readBigUInt64LE(o)), set: (b, o, v) => b.writeBigUInt64LE(BigInt(Math.trunc(v)), o) },
  i64: { size: 8, get: (b, o) => Number(b.readBigInt64LE(o)), set: (b, o, v) => b.writeBigInt64LE(BigInt(Math.trunc(v)), o) },
  f32: { size: 4, get: (b, o) => b.readFloatLE(o), set: (b, o, v) => b.writeFloatLE(v, o) },
  f64: { size: 8, get: (b, o) => b.readDoubleLE(o), set: (b, o, v) => b.writeDoubleLE(v, o) },
};

function payloadLength(spec) {
  return spec.fields.reduce((sum, [, type]) => sum + TYPE[type].size, 0);
}

/**
 * Encode one message into a MAVLink v2 frame.
 * @param {string} name message name (key of MESSAGES)
 * @param {object} values field values
 * @param {{sequence?: number, systemId?: number, componentId?: number}} [opts]
 * @returns {Buffer}
 */
export function encode(name, values = {}, opts = {}) {
  const spec = MESSAGES[name];
  if (!spec) throw new Error(`Unknown MAVLink message: ${name}`);
  const payload = Buffer.alloc(payloadLength(spec));
  let offset = 0;
  for (const [field, type] of spec.fields) {
    const value = values[field] ?? 0;
    TYPE[type].set(payload, offset, value);
    offset += TYPE[type].size;
  }

  const sequence = (opts.sequence ?? 0) & 0xff;
  const systemId = (opts.systemId ?? 1) & 0xff;
  const componentId = (opts.componentId ?? 1) & 0xff;

  const header = Buffer.alloc(MAVLINK_V2_HEADER_LEN);
  header.writeUInt8(MAVLINK_V2_MAGIC, 0);
  header.writeUInt8(payload.length, 1);
  header.writeUInt8(sequence, 2);
  header.writeUInt8(systemId, 3);
  header.writeUInt8(componentId, 4);
  header.writeUInt8(spec.id, 5);

  const crcInput = Buffer.concat([header.subarray(1), payload]);
  let crc = crcX25(crcInput);
  crc = crcX25(Buffer.from([spec.crcExtra]), crc);

  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc, 0);
  return Buffer.concat([header, payload, checksum]);
}

/**
 * Parse as many complete MAVLink v2 frames as possible from a buffer.
 * @returns {{messages: Array<{name: string, id: number, fields: object}>, rest: Buffer}}
 */
export function parse(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + MAVLINK_V2_HEADER_LEN <= buffer.length) {
    if (buffer[offset] !== MAVLINK_V2_MAGIC) {
      offset += 1;
      continue;
    }
    const payloadLen = buffer[offset + 1];
    const total = MAVLINK_V2_HEADER_LEN + payloadLen + 2;
    if (offset + total > buffer.length) break;

    const frame = buffer.subarray(offset, offset + total);
    const id = frame[5];
    const spec = MESSAGE_BY_ID[id];
    if (!spec) {
      offset += 1;
      continue;
    }

    const payload = frame.subarray(MAVLINK_V2_HEADER_LEN, MAVLINK_V2_HEADER_LEN + payloadLen);
    const crcInput = Buffer.concat([frame.subarray(1, MAVLINK_V2_HEADER_LEN), payload]);
    let crc = crcX25(crcInput);
    crc = crcX25(Buffer.from([spec.crcExtra]), crc);
    const expected = frame.readUInt16LE(total - 2);
    if (crc !== expected) {
      offset += 1;
      continue;
    }

    const fields = {};
    let inner = 0;
    for (const [field, type] of spec.fields) {
      fields[field] = TYPE[type].get(payload, inner);
      inner += TYPE[type].size;
    }
    messages.push({ name: spec.name, id, fields });
    offset += total;
  }
  return { messages, rest: buffer.subarray(offset) };
}

// --- Convenience encoders -------------------------------------------------

export const MAV_CMD_NAV_WAYPOINT = 16;
export const MAV_CMD_NAV_TAKEOFF = 22;
export const MAV_CMD_NAV_LAND = 21;
export const MAV_CMD_NAV_RETURN_TO_LAUNCH = 20;
export const MAV_CMD_DO_SET_MODE = 176;
export const MAV_CMD_COMPONENT_ARM_DISARM = 400;
export const MAV_CMD_DO_FLIGHTTERMINATION = 185;
export const MAV_FRAME_GLOBAL_RELATIVE_ALT = 3;

export function encodeHeartbeat(opts = {}) {
  return encode("HEARTBEAT", {
    custom_mode: 0,
    type: 2, // MAV_TYPE_QUADROTOR
    autopilot: 12, // MAV_AUTOPILOT_PX4
    base_mode: 0,
    system_status: 4,
    mavlink_version: 3,
    ...opts,
  });
}

export function encodeCommandLong(command, params = {}, opts = {}) {
  const p = Array.from({ length: 7 }, (_, i) => params[`param${i + 1}`] ?? 0);
  return encode("COMMAND_LONG", {
    param1: p[0],
    param2: p[1],
    param3: p[2],
    param4: p[3],
    param5: p[4],
    param6: p[5],
    param7: p[6],
    command,
    target_system: opts.targetSystem ?? 1,
    target_component: opts.targetComponent ?? 1,
    confirmation: 0,
  });
}

/**
 * Encode a mission upload (MISSION_COUNT + MISSION_ITEM_INT frames).
 * @param {Array<{lat:number,lon:number,altRel:number,hold?:number,action?:string}>} waypoints
 */
export function encodeMission(waypoints, opts = {}) {
  const frames = [];
  const targetSystem = opts.targetSystem ?? 1;
  const targetComponent = opts.targetComponent ?? 1;
  frames.push(
    encode("MISSION_COUNT", {
      count: waypoints.length,
      target_system: targetSystem,
      target_component: targetComponent,
    }),
  );
  waypoints.forEach((wp, index) => {
    let command = MAV_CMD_NAV_WAYPOINT;
    if (wp.action === "LAND") command = MAV_CMD_NAV_LAND;
    else if (wp.action === "TAKEOFF") command = MAV_CMD_NAV_TAKEOFF;
    frames.push(
      encode("MISSION_ITEM_INT", {
        param1: wp.hold ?? 0,
        param2: 0,
        param3: 0,
        param4: 0,
        x: Math.round(wp.lat * 1e7),
        y: Math.round(wp.lon * 1e7),
        z: wp.altRel,
        seq: index,
        command,
        target_system: targetSystem,
        target_component: targetComponent,
        frame: MAV_FRAME_GLOBAL_RELATIVE_ALT,
        current: index === 0 ? 1 : 0,
        autocontinue: 1,
      }),
    );
  });
  return frames;
}

export function encodeSetGpsGlobalOrigin(lat, lon, altMsl, opts = {}) {
  return encode("SET_GPS_GLOBAL_ORIGIN", {
    time_last_sent: Date.now() * 1000,
    latitude: Math.round(lat * 1e7),
    longitude: Math.round(lon * 1e7),
    altitude: Math.round(altMsl * 1000),
    target_system: opts.targetSystem ?? 1,
  });
}