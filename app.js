"use strict";

const SYGIC = "dd3f0ad1-6239-4e1f-81f1-91f6c9f01d86";
const SERVICE = "8f15bca0-a791-43b3-8c00-e6f89ff514a0";
const CHANNEL = "8f15bca1-a791-43b3-8c00-e6f89ff514a0";
const BODY_LIMIT = 96 * 1024;
const $ = id => document.getElementById(id);
const status = message => { $("status").textContent = message; };
let device, channel, connecting = false, sending = false, routeUploading = false;
let places = [];
let gpsWatch = null, phoneFix = null, gpsWrite = null;

try { $("key").value = localStorage.getItem("vandat.geoapify") || ""; } catch {}
const launch = new URLSearchParams(location.hash.slice(1));
const shared = launch.get("destination") ||
               new URLSearchParams(location.search).get("destination");
if (shared) $("destination").value = shared;
let sharedPending = Boolean(shared && launch.get("send") === "1");

function connection(message) {
  $("connection").textContent = message;
  $("connect").disabled = connecting || sending || Boolean(channel);
  $("send").disabled = !channel || sending;
}

function disconnected() {
  channel = null;
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
  phoneFix = null;
  $("gps").textContent = "GPS iPhone tạm ngừng.";
  connection("Đã ngắt BLE. Đang chờ kết nối lại.");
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
    if (sharedPending && $("key").value.trim()) {
      sharedPending = false;
      try {
        if (typeof destinationInput(shared) === "string") $("search").click();
        else $("route").requestSubmit();
      } catch (error) { status(error.message); }
    }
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
  const match = text.trim().match(/^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/);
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
    const name = url.searchParams.get("destination") || url.searchParams.get("query") ||
                 url.searchParams.get("q");
    if (name) return coordinates(name) || name;
    const place = url.pathname.match(/\/maps\/place\/([^/]+)/);
    if (place) {
      const marker = url.pathname.match(/!3d(-?[\d.]+)!4d(-?[\d.]+)/);
      if (marker && coordinates(marker.slice(1).join(","))) return coordinates(marker.slice(1).join(","));
      const label = decodeURIComponent(place[1]).replace(/\+/g, " ");
      return coordinates(label) || label;
    }
    const directions = url.pathname.match(/\/maps\/dir\/[^/]*\/([^/@][^/]*)/);
    if (directions) {
      const label = decodeURIComponent(directions[1]).replace(/\+/g, " ");
      return coordinates(label) || label;
    }
  }
  throw Error("Link này chưa có điểm đến đọc được. Dán tọa độ hoặc tên địa điểm.");
}

function apiKey() {
  const key = $("key").value.trim();
  if (!key) throw Error("Nhập API key Geoapify.");
  try { localStorage.setItem("vandat.geoapify", key); } catch {}
  return key;
}

async function geoapify(path, args) {
  const url = new URL(path, "https://api.geoapify.com");
  url.search = new URLSearchParams({...args, apiKey: apiKey()});
  let reply;
  try { reply = await fetch(url, {referrerPolicy:"strict-origin-when-cross-origin", cache:"no-store"}); }
  catch { throw Error("Chưa gọi được Geoapify. Kiểm tra Internet trên iPhone."); }
  if (reply.status === 401)
    throw Error("Geoapify 401: kiểm tra API key và cho phép origin https://vandal112.github.io trong MyProjects.");
  if (!reply.ok) throw Error("Geoapify báo lỗi " + reply.status + ". Kiểm tra khóa hoặc điểm đến.");
  return reply.json();
}

function currentPosition() {
  if (phoneFix && Date.now() - phoneFix.timestamp < 10000) {
    return Promise.resolve({lat: phoneFix.coords.latitude, lon: phoneFix.coords.longitude});
  }
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(Error("Trình duyệt chưa cung cấp GPS.")); return; }
    navigator.geolocation.getCurrentPosition(
      ({coords}) => resolve({lat: coords.latitude, lon: coords.longitude}),
      () => reject(Error("Chưa lấy được GPS. Cho phép Vị trí chính xác cho Bluefy.")),
      {enableHighAccuracy: true, timeout: 20000, maximumAge: 15000}
    );
  });
}

function writeBle(ble, packet) {
  return ble.writeValueWithResponse ? ble.writeValueWithResponse(packet) : ble.writeValue(packet);
}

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
  if (!channel || routeUploading || gpsWrite || document.hidden || !phoneFix) return;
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

$("destination").oninput = () => {
  sharedPending = false;
  places = [];
  $("results").hidden = $("resultsLabel").hidden = true;
};

$("search").onclick = async () => {
  const input = $("destination").value.trim();
  try {
    const target = destinationInput(input);
    if (typeof target !== "string") { status("Đã đọc tọa độ. Bấm lấy GPS và gửi tuyến."); return; }
    if (target.length < 3) throw Error("Nhập tối thiểu ba ký tự.");
    status("Đang tìm địa điểm…");
    const result = await geoapify("/v1/geocode/search", {text:target, filter:"countrycode:vn", limit:"8", lang:"vi"});
    if ($("destination").value.trim() !== input) return;
    places = (result.features || []).map(({geometry, properties}) => ({
      lat: geometry.coordinates[1], lon: geometry.coordinates[0], label: properties.formatted
    }));
    $("results").replaceChildren(...places.map((place, index) => new Option(place.label, index)));
    $("results").hidden = $("resultsLabel").hidden = !places.length;
    status(places.length ? "Chọn đúng địa điểm rồi gửi tuyến." : "Chưa tìm thấy địa điểm.");
  } catch (error) { status(error.message); }
};

function compactRoute(data) {
  const feature = data.features?.[0];
  const geometry = feature?.geometry;
  const legs = feature?.properties?.legs;
  if (geometry?.type !== "MultiLineString" || geometry.coordinates.length !== 1 ||
      legs?.length !== 1 || !Array.isArray(legs[0].steps)) throw Error("Geoapify chưa trả tuyến phù hợp.");
  const points = geometry.coordinates[0].map(([lon, lat]) => [
    Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5
  ]);
  return new TextEncoder().encode(JSON.stringify({route:{features:[{
    geometry:{type:"MultiLineString", coordinates:[points]},
    properties:{legs:[{steps:legs[0].steps.map(step => ({
      from_index:step.from_index, instruction:{type:step.instruction?.type || ""}
    }))}]}
  }]}}));
}

async function sendRoute(target, bytes, ble) {
  if (bytes.length > BODY_LIMIT) throw Error("Tuyến vượt 96 KB. Hãy chia thành hai chặng.");
  const write = value => writeBle(ble, value);
  const read = async () => (await ble.readValue()).getUint8(0);
  const begin = new DataView(new ArrayBuffer(13));
  begin.setUint8(0, 1);
  begin.setUint32(1, bytes.length, true);
  begin.setInt32(5, Math.round(target.lat * 1e5), true);
  begin.setInt32(9, Math.round(target.lon * 1e5), true);
  await write(begin);
  if (await read() !== 1) throw Error("ESP32 chưa sẵn sàng nhận tuyến.");
  const chunk = 19;
  const packet = new Uint8Array(chunk + 1);
  packet[0] = 2;
  let offset = 0;
  let lastGps = Date.now();
  while (offset < bytes.length) {
    const slice = bytes.subarray(offset, offset + chunk);
    packet.set(slice, 1);
    await write(packet.subarray(0, slice.length + 1));
    offset += slice.length;
    if (offset % (chunk * 24) === 0 || offset === bytes.length) {
      if (await read() !== 1) throw Error("Đường truyền BLE dừng khi gửi tuyến. Hãy kết nối lại rồi thử.");
      const now = Date.now();
      if (phoneFix && now - lastGps >= 2000 && now - phoneFix.timestamp <= 12000) {
        await write(gpsPacket(phoneFix.coords));
        lastGps = now;
      }
      status("Đang gửi BLE · " + Math.floor(100 * offset / bytes.length) + "%");
    }
  }
  await write(Uint8Array.of(3));
  for (let attempt = 0; attempt < 60; ++attempt) {
    const state = await read();
    if (state === 4) return;
    if (state === 5) throw Error("ESP32 chưa lưu được tuyến. Thử điểm gần hơn và kiểm tra log COM14 nếu vẫn lỗi.");
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw Error("Chưa nhận xác nhận lưu tuyến từ ESP32.");
}

$("route").onsubmit = async event => {
  event.preventDefault();
  if (!channel || sending) return;
  const ble = channel;
  sending = true;
  connection("Đã kết nối VANDAT qua BLE.");
  try {
    apiKey();
    const target = places[Number($("results").value)] || destinationInput($("destination").value.trim());
    if (typeof target === "string") throw Error("Bấm Tìm địa điểm rồi chọn kết quả.");
    status("Đang lấy GPS iPhone…");
    const start = await currentPosition();
    status("Đang tính tuyến xe máy…");
    const data = await geoapify("/v1/routing", {
      waypoints: start.lat + "," + start.lon + "|" + target.lat + "," + target.lon,
      mode:"motorcycle", details:"instruction_details", format:"geojson"
    });
    routeUploading = true;
    if (gpsWrite) await gpsWrite;
    await sendRoute(target, compactRoute(data), ble);
    status("ESP32 đã nhận tuyến. Xem bản đồ trên LCD.");
  } catch (error) { status(error.message || "Gửi tuyến BLE thất bại."); }
  finally {
    sending = false;
    routeUploading = false;
    connection(channel ? "Đã kết nối VANDAT qua BLE." : "Chưa kết nối BLE.");
    sendPhoneGps();
  }
};

connection(navigator.bluetooth ? "Chưa kết nối BLE." : "Hãy mở trang bằng Bluefy qua HTTPS.");
document.addEventListener("visibilitychange", reconnect);
setInterval(reconnect, 5000);
setInterval(sendPhoneGps, 2000);
reconnect();
