"use strict";

const SYGIC = "dd3f0ad1-6239-4e1f-81f1-91f6c9f01d86";
const SERVICE = "8f15bca0-a791-43b3-8c00-e6f89ff514a0";
const CHANNEL = "8f15bca1-a791-43b3-8c00-e6f89ff514a0";
const $ = id => document.getElementById(id);
const status = message => { $("status").textContent = message; };
let device, channel, connecting = false, sending = false;
let gpsWatch = null, phoneFix = null, gpsWrite = null;
let controlWrite = null, zoomTimer = null, previewBusy = false;

let sharedPending = false;

function formatDestination(point) {
  return point.lat.toFixed(7) + ", " + point.lon.toFixed(7);
}

function sendSharedDestination() {
  if (!sharedPending || !channel || sending) return;
  sharedPending = false;
  $("route").requestSubmit();
}

function acceptSharedDestination() {
  const launch = new URLSearchParams(location.hash.slice(1));
  const shared = launch.get("destination") || new URLSearchParams(location.search).get("destination");
  if (!shared) return;
  sharedPending = false;
  $("destination").value = shared;
  try {
    const point = destinationInput(shared);
    if (typeof point === "string") {
      status("Link chỉ có tên điểm đến. Mở Google Maps và sao chép vĩ độ, kinh độ của ghim.");
      return;
    }
    $("destination").value = formatDestination(point);
    sharedPending = launch.get("send") === "1";
    status(channel ? "Đã đọc tọa độ từ link." : "Đã đọc tọa độ. Đang chờ kết nối ESP32.");
    sendSharedDestination();
  } catch (error) { status(error.message); }
}

function connection(message) {
  $("connection").textContent = message;
  $("connect").disabled = connecting || sending || Boolean(channel);
  $("send").disabled = !channel || sending;
  for (const id of ["left", "ok", "right", "zoom"]) $(id).disabled = !channel || sending;
}

function disconnected() {
  channel = null;
  clearTimeout(zoomTimer);
  zoomTimer = null;
  $("zoom").value = "0";
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
  phoneFix = null;
  $("gps").textContent = "GPS iPhone tạm ngừng.";
  connection("Đã mất tín hiệu ESP32. Mở lại Bluefy khi ở gần để kết nối.");
}

async function attach(candidate) {
  if (connecting || channel) return;
  connecting = true;
  connection("Đang kết nối ESP32…");
  try {
    if (device !== candidate) {
      device?.removeEventListener("gattserverdisconnected", disconnected);
      device = candidate;
      device.addEventListener("gattserverdisconnected", disconnected);
    }
    const gatt = device.gatt.connected ? device.gatt : await device.gatt.connect();
    const service = await gatt.getPrimaryService(SERVICE);
    channel = await service.getCharacteristic(CHANNEL);
    connection("Đã kết nối VANDAT qua BLE.");
    startPhoneGps();
    sendSharedDestination();
  } catch {
    channel = null;
    connection("Chưa kết nối được. Đưa iPhone gần ESP32 và thử lại.");
  } finally {
    connecting = false;
    $("connect").disabled = sending || Boolean(channel);
  }
}

async function reconnect() {
  if (document.hidden || connecting || channel || !navigator.bluetooth) return;
  try {
    const savedId = localStorage.getItem("vandat.device");
    if (device) { await attach(device); return; }
    if (!savedId || !navigator.bluetooth.getDevices) return;
    const remembered = (await navigator.bluetooth.getDevices()).find(item => item.id === savedId);
    if (remembered) await attach(remembered);
  } catch {}
}

$("connect").onclick = async () => {
  if (!navigator.bluetooth) {
    connection("Mở trang này bằng Bluefy qua HTTPS.");
    return;
  }
  try {
    const selected = await navigator.bluetooth.requestDevice({
      filters: [{services: [SYGIC]}, {namePrefix: "ESP32_Sygic_HUD"}],
      optionalServices: [SERVICE]
    });
    try { localStorage.setItem("vandat.device", selected.id); } catch {}
    await attach(selected);
  } catch {
    connection("Chưa chọn được ESP32 trong Bluefy.");
  }
};

function coordinates(text) {
  let value = text.trim().replace(/^loc:\s*/i, "");
  if (value.startsWith("(") && value.endsWith(")")) value = value.slice(1, -1).trim();
  const match = value.match(/^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const [lat, lon] = match.slice(1).map(Number);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? {lat, lon} : null;
}

function destinationInput(text) {
  const direct = coordinates(text);
  if (direct) return direct;
  if (!/^https?:\/\//i.test(text)) return text;
  const url = new URL(text);
  const host = url.hostname.toLowerCase();
  if (host === "maps.app.goo.gl" || host === "goo.gl")
    throw Error("Đây là link rút gọn. Trong Google Maps, dùng Chia sẻ → Gui den VANDAT, hoặc dán tọa độ.");
  if (host === "maps.apple.com" || host.endsWith(".maps.apple.com")) {
    const query = url.searchParams;
    const coordinate = query.get("coordinate");
    if (coordinate && coordinates(coordinate)) return coordinates(coordinate);
    const name = query.get("destination") || query.get("daddr") || query.get("address") ||
                 query.get("q") || query.get("query") || query.get("name");
    if (name && !/^(dropped pin|marked location)$/i.test(name)) return coordinates(name) || name;
    const pin = query.get("coordinate") || query.get("ll");
    if (pin && coordinates(pin)) return coordinates(pin);
  }
  if (/^(?:www\.|maps\.)?google\.(?:com|com\.vn)$/.test(host)) {
    const name = url.searchParams.get("destination") || url.searchParams.get("daddr") ||
                 url.searchParams.get("query") || url.searchParams.get("q");
    if (name && coordinates(name)) return coordinates(name);
    const place = url.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/);
    if (place) {
      const data = decodeURIComponent(url.pathname) + " " + (url.searchParams.get("data") || "");
      const marker = data.match(/!8m2!3d(-?[\d.]+)!4d(-?[\d.]+)/) ||
                     data.match(/!3d(-?[\d.]+)!4d(-?[\d.]+)/);
      const reverseMarker = data.match(/!2d(-?[\d.]+)!3d(-?[\d.]+)/);
      if (marker && coordinates(marker[1]+","+marker[2])) return coordinates(marker[1]+","+marker[2]);
      if (reverseMarker && coordinates(reverseMarker[2]+","+reverseMarker[1]))
        return coordinates(reverseMarker[2]+","+reverseMarker[1]);
      const label = decodeURIComponent(place[1]).replace(/\+/g, " ");
      return coordinates(label) || label;
    }
    const directions = url.pathname.match(/\/maps\/dir\/[^/]*\/([^/@][^/]*)/);
    if (directions) {
      const label = decodeURIComponent(directions[1]).replace(/\+/g, " ");
      return coordinates(label) || label;
    }
    if (name) return name;
  }
  throw Error("Link này chưa có điểm đến đọc được. Dán tọa độ của điểm đến.");
}

function writeBle(ble, packet) {
  return ble.writeValueWithResponse ? ble.writeValueWithResponse(packet) : ble.writeValue(packet);
}

function sendControl(packet) {
  if (!channel || sending) return Promise.resolve();
  const ble = channel;
  const previous = controlWrite || gpsWrite || Promise.resolve();
  const command = previous.then(() => {
    if (channel === ble) return writeBle(ble, packet);
  }).catch(() => status("Chưa gửi được lệnh. Kiểm tra kết nối BLE."));
  controlWrite = command;
  command.finally(() => { if (controlWrite === command) controlWrite = null; });
  return command;
}

for (const [id, code] of [["left", 1], ["right", 2], ["ok", 3]]) {
  $(id).onclick = () => sendControl(Uint8Array.of(6, code));
}

function zoomPacket(opcode, value) {
  const data = new DataView(new ArrayBuffer(3));
  data.setUint8(0, opcode);
  data.setInt16(1, value, true);
  return data;
}

const zoom = $("zoom");
zoom.oninput = () => {
  if (!channel || zoomTimer !== null || previewBusy) return;
  zoomTimer = setTimeout(() => {
    zoomTimer = null;
    previewBusy = true;
    sendControl(zoomPacket(7, Number(zoom.value)))
      .finally(() => { previewBusy = false; });
  }, 70);
};
function finishZoom(cancelled) {
  clearTimeout(zoomTimer);
  zoomTimer = null;
  const amount = Number(zoom.value);
  zoom.value = "0";
  if (!channel) return;
  const step = cancelled || Math.abs(amount) < 12 ? 0 : Math.sign(amount);
  sendControl(zoomPacket(8, step));
}
zoom.onchange = () => finishZoom(false);
zoom.onpointercancel = () => finishZoom(true);

function startPhoneGps() {
  if (gpsWatch !== null) return;
  if (!navigator.geolocation) {
    $("gps").textContent = "Bluefy chưa cung cấp GPS.";
    return;
  }
  $("gps").textContent = "Đang lấy GPS iPhone…";
  gpsWatch = navigator.geolocation.watchPosition(
    position => {
      if (position.coords.accuracy > 80) return;
      phoneFix = position;
      sendPhoneGps();
    },
    () => { $("gps").textContent = "Chưa có GPS. Cấp quyền Vị trí chính xác cho Bluefy."; },
    {enableHighAccuracy:true, timeout:20000, maximumAge:5000}
  );
}

function gpsPacket(coords) {
  const packet = new DataView(new ArrayBuffer(11));
  packet.setUint8(0, 4);
  packet.setInt32(1, Math.round(coords.latitude * 1e7), true);
  packet.setInt32(5, Math.round(coords.longitude * 1e7), true);
  const speed = coords.speed;
  packet.setUint16(9, Number.isFinite(speed) && speed >= 0 && speed < 655
    ? Math.round(speed * 100) : 65535, true);
  return packet;
}

function sendPhoneGps() {
  if (!channel || sending || gpsWrite || controlWrite || !phoneFix) return;
  if (Date.now() - phoneFix.timestamp > 12000) {
    $("gps").textContent = "Đang chờ cập nhật GPS iPhone…";
    return;
  }
  const ble = channel;
  gpsWrite = writeBle(ble, gpsPacket(phoneFix.coords))
    .then(() => {
      if (channel === ble) $("gps").textContent = "Đang gửi GPS iPhone qua BLE.";
    })
    .catch(() => {
      if (channel === ble) $("gps").textContent = "Chưa gửi được GPS qua BLE.";
    })
    .finally(() => { gpsWrite = null; });
}

$("destination").oninput = () => { sharedPending = false; };
$("destination").onchange = () => {
  try {
    const point = destinationInput($("destination").value.trim());
    if (typeof point !== "string") $("destination").value = formatDestination(point);
  } catch (error) { status(error.message); }
};

$("route").onsubmit = async event => {
  event.preventDefault();
  if (!channel || sending) return;
  sharedPending = false;
  const ble = channel;
  sending = true;
  connection("Đã kết nối VANDAT qua BLE.");
  try {
    const target = destinationInput($("destination").value.trim());
    if (!target || typeof target === "string") throw Error("Nhập vĩ độ, kinh độ hoặc link có tọa độ.");
    $("destination").value = formatDestination(target);
    if (controlWrite || gpsWrite) await (controlWrite || gpsWrite);
    const packet = new DataView(new ArrayBuffer(9));
    packet.setUint8(0, 5);
    packet.setInt32(1, Math.round(target.lat * 1e7), true);
    packet.setInt32(5, Math.round(target.lon * 1e7), true);
    await writeBle(ble, packet);
    const reply = await ble.readValue();
    if (reply.getUint8(0) !== 4) throw Error("ESP32 chưa xác nhận tọa độ điểm đến.");
    status("ESP32 đã nhận điểm đến.");
  } catch (error) {
    status(error.message || "Gửi điểm đến thất bại.");
  } finally {
    sending = false;
    connection(channel ? "Đã kết nối VANDAT qua BLE." : "Chưa kết nối BLE.");
    sendPhoneGps();
    sendSharedDestination();
  }
};

connection(navigator.bluetooth ? "Chưa kết nối BLE." : "Hãy mở trang bằng Bluefy qua HTTPS.");
acceptSharedDestination();
window.addEventListener("hashchange", acceptSharedDestination);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  reconnect();
  sendPhoneGps();
});
setInterval(reconnect, 5000);
setInterval(sendPhoneGps, 2000);
reconnect();
