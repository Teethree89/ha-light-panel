const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const PACKAGE_VERSION = require('./package.json').version;

// ---------------------------------------------------------------------------
// Config loading
//
// Everything the panel renders is described by a config file. The built-in
// DEFAULT_CONFIG below is the reference deployment, so the server still starts
// and renders with no config file present. Anything in the config file is
// merged over those defaults, and environment variables win over both.
// ---------------------------------------------------------------------------

const CONFIG_PATH = process.env.CONFIG_PATH || path.resolve(__dirname, 'config.json');

const DEFAULT_CONFIG = {
  // Optional operations hooks for a Blink live-view proxy running next to the
  // panel. Every field is opt-in: with `proxyStatusUrl` unset the Blink Status
  // button, its modal, and the /cameras/blink-* routes do not exist, and the
  // panel behaves exactly as it does without this section.
  //
  // The restart spool exists because a hardened panel service
  // (NoNewPrivileges, ProtectSystem=strict) cannot restart the proxy itself.
  // A root systemd .path unit watches the request file instead.
  blinkOps: {
    proxyStatusUrl: '',
    proxyRestartSpool: ''
  },
  server: {
    host: '0.0.0.0',
    port: 8890,
    pollMs: 2000
  },
  homeAssistant: {
    url: 'http://homeassistant.local:8123',
    browserUrl: '',
    secureBrowserUrl: ''
  },
  panel: {
    title: 'Frameo Climate',
    thermostats: {
      primary: { entity: 'climate.my_ecobee_3', tempEntity: 'sensor.my_ecobee_current_temperature_2' },
      mini: { entity: 'climate.kitchen_mini_split' }
    },
    metrics: {
      roomTemp: 'sensor.hybrid_hvac_room_temperature',
      roomHumidity: 'sensor.hybrid_hvac_room_humidity',
      averageTemp: 'sensor.hybrid_hvac_average_temperature',
      outsideTemp: 'sensor.gree_vireo_24k_outside_temperature',
      action: 'sensor.gree_inferred_action',
      cpuTemp: 'sensor.ha_server_cpu_temp',
      ddrTemp: 'sensor.ha_server_ddr_temp',
      ramUsed: 'sensor.ha_server_ram_used',
      cpuLoad: 'sensor.ha_server_cpu_load',
      diskUsed: 'sensor.ha_server_disk_used'
    },
    mode: {
      operatingState: 'sensor.hybrid_hvac_operating_state',
      miniMode: 'climate.kitchen_mini_split',
      action: 'sensor.gree_inferred_action',
      airflowBoostTimer: 'timer.hybrid_hvac_airflow_boost',
      dryAssistTimer: 'timer.hybrid_hvac_dry_assist',
      postDryFanTimer: 'timer.hybrid_hvac_post_dry_fan_purge',
      automationEnabled: 'input_boolean.hybrid_hvac_heat_control_enabled',
      thermostatUnavailable: 'binary_sensor.hybrid_hvac_active_thermostat_unavailable',
      heatDemand: 'binary_sensor.hybrid_hvac_heat_demand',
      coolDemand: 'binary_sensor.hybrid_hvac_cool_demand',
      humidityDemand: 'binary_sensor.hybrid_hvac_dehumidify_recommended',
      heatingStates: ['gree_heating'],
      coolingStates: ['gree_cooling']
    },
    comfort: {
      heatTarget: 'sensor.hybrid_hvac_heat_target',
      coolTarget: 'sensor.hybrid_hvac_cool_target',
      holdActive: 'input_boolean.hybrid_hvac_comfort_hold_active',
      scheduleEnabled: 'input_boolean.hybrid_hvac_schedule_enabled',
      schedulePeriod: 'sensor.hybrid_hvac_schedule_period',
      scheduleProfile: 'sensor.hybrid_hvac_schedule_comfort_setting'
    },
    balance: {
      manualOverrideTimer: 'timer.hybrid_hvac_airflow_manual_override',
      focusZone: 'sensor.hybrid_hvac_airflow_focus_zone',
      focusRooms: ['Living Room', 'Master Bedroom', 'Rennis Room'],
      activeStates: ['gree_cooling', 'gree_heating']
    },
    actions: {
      cooler: { service: 'script.hybrid_hvac_adjust_comfort_temperature', data: { direction: 'down', step: 1 } },
      warmer: { service: 'script.hybrid_hvac_adjust_comfort_temperature', data: { direction: 'up', step: 1 } },
      reset: { service: 'script.hybrid_hvac_reset_gree_target', data: {} },
      assist: { service: 'script.hybrid_hvac_start_airflow_assist_now', data: {} },
      silenceAlarm: { service: 'script.family_safety_hush_active_smoke_alarms', data: {} }
    },
    // Optional /hvac-settings page, reached from the Settings button. Drop the
    // whole block (or blank out the entities) and the button and the route
    // both disappear.
    settings: {
      title: 'HVAC Settings',
      // Optional hold-everything switch for hands-on service. Drop the block
      // (or blank `entity`) and the row, its confirmations, the `maintenance`
      // mode badge and the maintenanceModeSet action all disappear.
      maintenance: {
        entity: 'input_boolean.hybrid_hvac_maintenance_mode',
        startService: 'script.hybrid_hvac_maintenance_mode_start',
        stopService: 'script.hybrid_hvac_maintenance_mode_stop',
        label: 'Maintenance Mode',
        modeLabel: 'Maintenance',
        modeDetail: 'HVAC held for service',
        banner: 'Maintenance mode is ON. The mini split is off and nothing in Home Assistant will command it or the furnace fan until you turn this off.',
        hint: 'For coil cleaning and other hands-on service. Turning this on shuts the mini split off and holds every HVAC automation \u2014 comfort control, airflow boosts, dry assist, X-Fan, the furnace-fan circulation assists and the IP watchdog \u2014 so nothing can spin the unit up while you are working on it. It also switches X-Fan off, so the coil-dry blower does not keep spinning after the unit powers down. The thermostat keeps running the furnace on its own schedule. It never expires on its own; you turn it back off here when you are done.',
        on: {
          title: 'Turn on maintenance mode?',
          lead: 'This shuts the mini split off and holds every HVAC automation. Before you start spraying:',
          confirmLabel: 'I Understand \u2014 Hold the HVAC',
          steps: [
            'Wait for the indoor fan to stop. The unit powers down first, then X-Fan is switched off \u2014 give it a few seconds.',
            'Kill power to the mini split at its disconnect or breaker \u2014 software cannot stop an IR remote or a board fault.',
            'Cover or unplug anything below the indoor head that should not get wet.',
            'Have a drain path or catch bag for the runoff.'
          ]
        },
        off: {
          title: 'End maintenance mode?',
          lead: 'HVAC automation resumes immediately and the unit can start within seconds. Before you confirm:',
          confirmLabel: 'I Understand \u2014 Resume HVAC',
          steps: [
            'Hands, tools and rags are clear of the indoor and outdoor units.',
            'Panels and filters are back on and the condensate drain is clear.',
            'Power is restored at the disconnect or breaker.'
          ]
        }
      },
      humidityCooling: {
        entity: 'input_boolean.hybrid_hvac_humidity_biased_cooling_enabled',
        label: 'Humidity-Biased Cooling',
        hint: 'When indoor humidity is above the max humidity setting, this lowers the mini split\'s cooling target a few degrees so it keeps condensing water instead of just cooling dry air. Turning it off leaves cooling at the plain comfort target regardless of humidity.'
      },
      seasonalMode: {
        entity: 'input_select.hybrid_hvac_seasonal_mode',
        furnaceGuard: 'binary_sensor.hybrid_hvac_furnace_outdoor_guard_active',
        label: 'Seasonal Mode',
        hint: 'Switching modes means physically reconfiguring the registers, their covers, the furnace, and the fresh air intake. Tapping the mode you are not in shows the checklist before anything changes. Summer Mode also holds the furnace back automatically, regardless of outdoor temperature, since the registers and fresh air intake are covered; Winter Mode leaves the furnace fully available.',
        options: [
          {
            value: 'Winter',
            label: 'Winter Mode',
            icon: '\u2744\ufe0f',
            title: 'Switch to Winter Mode?',
            confirmLabel: 'I Understand \u2014 Switch to Winter',
            steps: ['Open all supply registers.', 'Open the fresh air intake.']
          },
          {
            value: 'Summer',
            label: 'Summer Mode',
            icon: '\u2600\ufe0f',
            title: 'Switch to Summer Mode?',
            confirmLabel: 'I Understand \u2014 Switch to Summer',
            steps: [
              'Close all supply registers.',
              'Put the register covers on.',
              'Open the furnace.',
              'Close the fresh air intake.'
            ]
          }
        ]
      }
    },
    statusPanel: {
      label: 'Status',
      heart: 'sensor.renni_s_smart_sock_heart_rate',
      oxygen: 'sensor.renni_s_smart_sock_o2_saturation',
      oxygenAverage: 'sensor.renni_s_smart_sock_o2_saturation_10_minute_average',
      battery: 'sensor.renni_s_smart_sock_battery_percentage',
      remaining: 'sensor.renni_s_smart_sock_battery_remaining',
      signal: 'sensor.renni_s_smart_sock_signal_strength',
      skinTemp: 'sensor.renni_s_smart_sock_skin_temperature',
      sleep: 'sensor.renni_s_smart_sock_sleep_state',
      charging: 'binary_sensor.renni_s_smart_sock_charging',
      sockOff: 'binary_sensor.renni_s_smart_sock_sock_off',
      disconnected: 'binary_sensor.renni_s_smart_sock_sock_disconnected_alert',
      alerts: [
        'binary_sensor.renni_s_smart_sock_high_heart_rate_alert',
        'binary_sensor.renni_s_smart_sock_low_heart_rate_alert',
        'binary_sensor.renni_s_smart_sock_high_oxygen_alert',
        'binary_sensor.renni_s_smart_sock_low_oxygen_alert',
        'binary_sensor.renni_s_smart_sock_low_battery_alert',
        'binary_sensor.renni_s_smart_sock_lost_power_alert'
      ]
    },
    safetyPanel: {
      rooms: [
        {
          id: 'kitchen',
          label: 'Kitchen',
          smoke: [
            'binary_sensor.kitchen_smoke_alarm',
            'binary_sensor.kitchen_hardwire_smoke_alarm',
            'binary_sensor.kitchen_too_much_smoke'
          ],
          co: 'binary_sensor.kitchen_co_alarm'
        },
        {
          id: 'office',
          label: 'Office',
          smoke: [
            'binary_sensor.office_smoke_alarm',
            'binary_sensor.office_hardwire_smoke_alarm',
            'binary_sensor.office_too_much_smoke'
          ]
        },
        {
          id: 'master',
          label: 'Master',
          smoke: [
            'binary_sensor.master_smoke_alarm',
            'binary_sensor.master_hardwire_smoke_alarm',
            'binary_sensor.master_too_much_smoke'
          ]
        },
        {
          id: 'rennis',
          label: "Renni's",
          smoke: [
            'binary_sensor.rennis_room_smoke_alarm',
            'binary_sensor.rennis_room_hardwire_smoke_alarm',
            'binary_sensor.rennis_room_too_much_smoke'
          ]
        },
        {
          id: 'living',
          label: 'Living',
          smoke: [
            'binary_sensor.living_room_smoke_alarm',
            'binary_sensor.living_room_hardwire_smoke_alarm',
            'binary_sensor.living_room_too_much_smoke'
          ]
        }
      ]
    },
    rooms: [
      {
        id: 'living',
        label: 'Living Room',
        temp: 'sensor.sonoff_snzb_02dr2_temperature',
        humidity: 'sensor.sonoff_snzb_02dr2_humidity',
        battery: 'sensor.sonoff_snzb_02dr2_battery'
      },
      {
        id: 'master',
        label: 'Master Bedroom',
        temp: 'sensor.sonoff_snzb_02dr2_temperature_2',
        humidity: 'sensor.sonoff_snzb_02dr2_humidity_2',
        battery: 'sensor.sonoff_snzb_02dr2_battery_2'
      },
      {
        id: 'rennis',
        label: 'Rennis Room',
        temp: 'sensor.sonoff_snzb_02dr2_temperature_3',
        humidity: 'sensor.sonoff_snzb_02dr2_humidity_3',
        battery: 'sensor.sonoff_snzb_02dr2_battery_3',
        extra: { type: 'statusPanel' }
      },
      {
        id: 'ecobee',
        label: 'Ecobee',
        temp: [
          'sensor.my_ecobee_current_temperature_2',
          { entity: 'climate.my_ecobee_3', attribute: 'current_temperature' }
        ],
        humidity: { entity: 'climate.my_ecobee_3', attribute: 'current_humidity' },
        extra: { entity: 'climate.my_ecobee_3', hvacModeLabel: true }
      },
      {
        id: 'mini',
        label: 'Mini Split',
        temp: { entity: 'climate.kitchen_mini_split', attribute: 'current_temperature' },
        miniStatus: {
          mode: 'climate.kitchen_mini_split',
          fan: { entity: 'climate.kitchen_mini_split', attribute: 'fan_mode' },
          action: 'sensor.gree_inferred_action'
        }
      },
      {
        id: 'whole',
        label: 'Whole Home',
        temp: ['sensor.hybrid_hvac_average_temperature', 'sensor.hybrid_hvac_room_temperature'],
        humidity: 'sensor.hybrid_hvac_room_humidity',
        extra: { type: 'comfortStatus' }
      }
    ]
  },
  cameraPanel: {
    alarmEntity: 'alarm_control_panel.blink_114_cooper',
    liveProxyEntity: 'binary_sensor.blink_liveview_proxy',
    snapshotRefreshPath: '/api/blink_liveview_proxy/cameras/{slug}/snapshot-refresh'
  },
  cameras: [
    {
      slug: 'driveway',
      label: 'Driveway',
      sourceEntity: 'camera.driveway',
      liveEntity: 'camera.blink_live_driveway',
      batteryEntity: 'binary_sensor.driveway_battery',
      motionEntity: 'binary_sensor.driveway_motion',
      motionSwitch: 'switch.driveway_camera_motion_detection',
      tempEntity: 'sensor.blink_driveway_temperature'
    },
    {
      slug: 'back_porch',
      label: 'Back Porch',
      sourceEntity: 'camera.back_porch',
      liveEntity: 'camera.blink_live_back_porch',
      batteryEntity: 'binary_sensor.back_porch_battery',
      motionEntity: 'binary_sensor.back_porch_motion',
      motionSwitch: 'switch.back_porch_camera_motion_detection',
      tempEntity: 'sensor.blink_back_porch_temperature'
    },
    {
      slug: 'riccis_window',
      label: "Ricci's Window",
      sourceEntity: 'camera.riccis_window',
      liveEntity: 'camera.blink_live_riccis_window',
      batteryEntity: 'binary_sensor.riccis_window_battery',
      motionEntity: 'binary_sensor.riccis_window_motion',
      motionSwitch: 'switch.riccis_window_camera_motion_detection',
      tempEntity: 'sensor.blink_riccis_window_temperature'
    },
    {
      slug: 'back_door',
      label: 'Back Door',
      sourceEntity: 'camera.back_door',
      liveEntity: 'camera.blink_live_back_door',
      batteryEntity: 'binary_sensor.back_door_battery',
      motionEntity: 'binary_sensor.back_door_motion',
      motionSwitch: 'switch.back_door_camera_motion_detection',
      tempEntity: 'sensor.blink_back_door_temperature'
    },
    {
      slug: 'oven_cam',
      label: 'Oven Cam',
      sourceEntity: 'camera.oven_cam',
      liveEntity: 'camera.blink_live_oven_cam',
      powerLabel: 'USB power',
      motionEntity: 'binary_sensor.oven_cam_motion',
      motionSwitch: 'switch.oven_cam_camera_motion_detection'
    },
    {
      slug: 'front_droor',
      label: 'Front Door',
      sourceEntity: 'camera.front_droor',
      liveEntity: 'camera.blink_live_front_droor',
      ignoreBatteryLevel: true,
      batteryEntity: 'binary_sensor.front_droor_battery',
      motionEntity: 'binary_sensor.front_droor_motion',
      motionSwitch: 'switch.front_droor_camera_motion_detection'
    }
  ]
};

// Lets a systemd adoption turn a legacy built-in deployment into an explicit,
// reviewable config.json without starting the HTTP server or reading secrets.
// Keep this immediately after DEFAULT_CONFIG so it always exports the exact
// reference layout that an older config-less service was rendering.
if (process.argv.includes('--print-default-config')) {
  process.stdout.write(`${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  process.exit(0);
}

// JSON with `//` and `/* */` comments, matching scripts/validate-config.js.
function stripJsonComments(text) {
  let output = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      output += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 1;
      continue;
    }
    output += char;
  }
  return output;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Objects merge key by key; arrays and scalars are replaced outright, so a
// config file that lists three rooms gets exactly three rooms.
function mergeConfig(base, override) {
  if (!isPlainObject(override)) return override === undefined ? base : override;
  if (!isPlainObject(base)) return override;
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = value === undefined ? result[key] : mergeConfig(result[key], value);
  }
  return result;
}

// Sections that map one specific house's entities. When a config file is
// supplied these come from that file alone — inheriting the reference
// deployment here would show a new user cameras and smoke alarms they do not
// own, just because they omitted a key. Structural defaults (server ports,
// labels, titles) are still inherited.
const DEPLOYMENT_SECTIONS = [
  ['panel', 'metrics'],
  ['panel', 'mode'],
  ['panel', 'comfort'],
  ['panel', 'balance'],
  ['panel', 'actions'],
  ['panel', 'settings'],
  ['blinkOps'],
  ['panel', 'thermostats'],
  ['panel', 'statusPanel'],
  ['panel', 'safetyPanel'],
  ['panel', 'rooms'],
  ['cameraPanel'],
  ['cameras']
];

function withoutDeploymentSections(config) {
  const clone = structuredClone(config);
  for (const keys of DEPLOYMENT_SECTIONS) {
    let node = clone;
    for (let index = 0; index < keys.length - 1 && node; index += 1) node = node[keys[index]];
    if (node) delete node[keys[keys.length - 1]];
  }
  return clone;
}

let FILE_CONFIG = {};

function loadConfig() {
  let fileConfig = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileConfig = JSON.parse(stripJsonComments(fs.readFileSync(CONFIG_PATH, 'utf8')));
      console.log(`Loaded config: ${CONFIG_PATH}`);
    } catch (error) {
      console.error(`Config error in ${CONFIG_PATH}: ${error.message}`);
      console.error('Falling back to built-in defaults.');
      fileConfig = {};
    }
  } else {
    console.log(`No config at ${CONFIG_PATH}; using built-in defaults.`);
  }
  // Retain the user-authored shape separately from the merged runtime
  // configuration. The visual layout editor exports this version, so it never
  // leaks reference-house defaults into a user's config file.
  FILE_CONFIG = structuredClone(fileConfig);
  const base = Object.keys(fileConfig).length
    ? withoutDeploymentSections(DEFAULT_CONFIG)
    : DEFAULT_CONFIG;
  return mergeConfig(base, fileConfig);
}

const CONFIG = loadConfig();
const PANEL = CONFIG.panel || {};
const LABELS = PANEL.labels || {};
const CAMERA_PANEL = CONFIG.cameraPanel || {};
const CAMERAS = Array.isArray(CONFIG.cameras) ? CONFIG.cameras : [];

// A bad env value used to yield NaN, which silently listened on a random port
// and made the poll throttle compare against NaN (that is, poll every request).
function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const HOST = process.env.HOST || CONFIG.server?.host || '0.0.0.0';
const PORT = positiveNumber(process.env.PORT, positiveNumber(CONFIG.server?.port, 8890));
const POLL_MS = Math.max(750, positiveNumber(process.env.POLL_MS, positiveNumber(CONFIG.server?.pollMs, 2000)));
const SECRET_FILE = process.env.HA_SECRET_FILE || '';
// A systemd install can opt into safe on-demand updates. The Node service is
// deliberately unprivileged: it only creates this request file. A root-owned
// .path unit consumes it and runs the updater outside this process.
const UPDATE_REQUEST_PATH = process.env.UPDATE_REQUEST_PATH || '';
const UPDATE_SERVICE = process.env.UPDATE_SERVICE || '';

const ENTITY_ID_PATTERN = /^[a-z_]+\.[a-z0-9_]+$/;

// Rather than maintain a hand-written list that drifts from the config, walk
// the whole config and collect every string that looks like an entity id.
function collectEntityIds(node, found = new Set()) {
  if (typeof node === 'string') {
    if (ENTITY_ID_PATTERN.test(node)) found.add(node);
    return found;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectEntityIds(item, found);
    return found;
  }
  if (isPlainObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      // Service ids (script.foo) live under `actions` and are not entities to poll.
      if (key === 'service') continue;
      collectEntityIds(value, found);
    }
  }
  return found;
}

const BLINK_OPS = CONFIG.blinkOps || {};

// The Blink Status modal and its routes only exist when a proxy status URL is
// configured; everything inside the modal degrades further on its own.
function blinkOpsEnabled() {
  return Boolean(BLINK_OPS.proxyStatusUrl);
}

const ENTITY_IDS = [...collectEntityIds({ panel: PANEL, cameraPanel: CAMERA_PANEL, cameras: CAMERAS })];
const ENTITY_ID_SET = new Set(ENTITY_IDS);

let stateById = {};
let lastPollAt = 0;
let pollPromise = null;
let lastError = '';
function readSecretText() {
  if (!SECRET_FILE || !fs.existsSync(SECRET_FILE)) return '';
  return fs.readFileSync(SECRET_FILE, 'utf8');
}

function readSecretField(sectionName, fieldName) {
  const text = readSecretText();
  if (!text) return '';
  const section = text.split(`## ${sectionName}`)[1]?.split('\n## ')[0] || text;
  const match = section.match(new RegExp(`- ${escapeRegex(fieldName)}:\\s*` + '`?([^`\\n]+)`?'));
  return match ? match[1].trim() : '';
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function haBaseUrl() {
  return trimSlash(
    process.env.HA_URL ||
    CONFIG.homeAssistant?.url ||
    readSecretField('Home Assistant UI', 'URL') ||
    'http://homeassistant.local:8123'
  );
}

function haBrowserUrl() {
  if (process.env.HA_BROWSER_URL) return trimSlash(process.env.HA_BROWSER_URL);
  if (CONFIG.homeAssistant?.browserUrl) return trimSlash(CONFIG.homeAssistant.browserUrl);
  const fallbackIp = readSecretField('SSH', 'Fallback IP');
  if (fallbackIp) return `http://${fallbackIp}:8123`;
  return haBaseUrl();
}

function haSecureBrowserUrl() {
  if (process.env.HA_SECURE_BROWSER_URL) return trimSlash(process.env.HA_SECURE_BROWSER_URL);
  if (CONFIG.homeAssistant?.secureBrowserUrl) return trimSlash(CONFIG.homeAssistant.secureBrowserUrl);
  try {
    const url = new URL(haBrowserUrl());
    return `https://${url.hostname}`;
  } catch (error) {
    return '';
  }
}

function haToken() {
  return process.env.HA_TOKEN || readSecretField('Home Assistant API', 'Long-Lived Access Token');
}

function trimSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

async function haFetch(apiPath, options = {}) {
  const token = haToken();
  if (!token) throw new Error(`Missing HA token. Set HA_TOKEN or HA_SECRET_FILE.`);

  const response = await fetch(`${haBaseUrl()}${apiPath}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HA ${response.status} ${response.statusText}: ${body.slice(0, 180)}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) return null;
  return response.json();
}

// `passthrough` returns non-2xx responses to the caller instead of throwing, so
// a proxy can relay the real status rather than collapsing it into a 500.
async function haRawFetch(apiPath, options = {}) {
  const { passthrough = false, ...fetchOptions } = options;
  const token = haToken();
  if (!token) throw new Error(`Missing HA token. Set HA_TOKEN or HA_SECRET_FILE.`);

  const response = await fetch(`${haBaseUrl()}${apiPath}`, {
    ...fetchOptions,
    headers: {
      authorization: `Bearer ${token}`,
      ...(fetchOptions.headers || {})
    }
  });

  if (!passthrough && !response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HA ${response.status} ${response.statusText}: ${body.slice(0, 180)}`);
  }

  return response;
}

// A live page that has been open a while is holding an expired token, and it
// cannot mint its own replacement -- an expired token proves nothing, which is
// the whole point of expiry. The panel can, because it holds Home Assistant
// credentials. Prefers the proxy's own browser token: it is scoped to one
// camera and its TTL slides forward on every use, so a running stream never
// expires underneath itself. Proxy builds without that route fall back to the
// camera entity's current access token, correct at the moment it is handed
// out, which is all a restart needs.
async function liveViewToken(camera) {
  const slug = String(camera.slug);
  try {
    const payload = await haFetch(
      `/api/blink_liveview_proxy/cameras/${encodeURIComponent(slug)}/token`
    );
    const token = String((payload && payload.token) || '');
    if (token) {
      return { token, expiresIn: Number(payload.expires_in) || null };
    }
  } catch (error) {
    // Older proxy, or the proxy is down. The entity attribute still works.
  }

  // Forced: the throttled poll would hand back the same stale token that sent
  // the caller here, which is the whole failure this route exists to end.
  await pollStates(true);
  return { token: String(attr(camera.liveEntity, 'access_token', '')), expiresIn: null };
}

async function proxyHaResponse(req, res, apiPath, options = {}) {
  const response = await haRawFetch(apiPath, {
    method: req.method,
    headers: pickForwardHeaders(req.headers),
    passthrough: true
  });

  const headers = {
    'content-type': response.headers.get('content-type') || 'application/octet-stream',
    'cache-control': options.cacheControl || response.headers.get('cache-control') || 'no-store'
  };

  // Range metadata has to survive the hop or the browser cannot seek a clip or
  // a live stream. content-length and content-encoding are deliberately not
  // forwarded: fetch() already decompressed the body, so the upstream values
  // would describe bytes we are no longer sending.
  for (const name of ['content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }

  if (options.rewriteHtml) {
    const text = await response.text();
    send(res, response.status, headers, text);
    return;
  }

  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }

  const reader = response.body.getReader();
  let closed = false;
  req.on('close', () => {
    closed = true;
    reader.cancel().catch(() => {});
  });

  try {
    while (!closed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise(resolve => res.once('drain', resolve));
      }
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

function proxyHaWebSocket(req, socket, head, apiPath) {
  const token = haToken();
  if (!token) {
    socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\nMissing HA token');
    socket.destroy();
    return;
  }

  let target;
  try {
    target = new URL(haBaseUrl());
  } catch (error) {
    socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\nInvalid HA URL');
    socket.destroy();
    return;
  }

  const transport = target.protocol === 'https:' ? https : http;
  const upstreamReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    method: 'GET',
    path: apiPath,
    headers: {
      ...req.headers,
      host: target.host,
      authorization: `Bearer ${token}`
    }
  });

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    socket.write(
      `HTTP/1.1 ${upstreamRes.statusCode || 101} ${upstreamRes.statusMessage || 'Switching Protocols'}\r\n` +
      Object.entries(upstreamRes.headers)
        .map(([name, value]) => Array.isArray(value)
          ? value.map(item => `${name}: ${item}`).join('\r\n')
          : `${name}: ${value}`)
        .join('\r\n') +
      '\r\n\r\n'
    );
    if (upstreamHead?.length) socket.write(upstreamHead);
    if (head?.length) upstreamSocket.write(head);
    upstreamSocket.on('error', () => socket.destroy());
    socket.on('error', () => upstreamSocket.destroy());
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });

  upstreamReq.on('response', response => {
    socket.write(
      `HTTP/1.1 ${response.statusCode || 502} ${response.statusMessage || 'Bad Gateway'}\r\n` +
      Object.entries(response.headers)
        .map(([name, value]) => Array.isArray(value)
          ? value.map(item => `${name}: ${item}`).join('\r\n')
          : `${name}: ${value}`)
        .join('\r\n') +
      '\r\n\r\n'
    );
    response.pipe(socket);
  });

  upstreamReq.on('error', error => {
    if (!socket.destroyed) {
      socket.write(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n${error.message}`);
      socket.destroy();
    }
  });

  upstreamReq.end();
}

function blinkStaticAliasPath(pathname) {
  const legacyPrefix = '/local/blink-liveview-proxy/';
  if (!pathname.startsWith(legacyPrefix)) return pathname;
  return `/api/blink_liveview_proxy/static/${encodeURIComponent(pathname.slice(legacyPrefix.length))}`;
}

// A malformed Host header (`Host: a b`) makes `new URL` throw ERR_INVALID_URL.
// At the top of a request handler that throw is uncaught and takes the whole
// process down, so parsing is contained here and falls back to a fixed base.
function parseRequestUrl(req) {
  try {
    return new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (error) {
    try {
      return new URL(req.url, 'http://localhost');
    } catch (innerError) {
      return null;
    }
  }
}

function pickForwardHeaders(headers) {
  const picked = {};
  for (const name of ['accept', 'range', 'user-agent']) {
    if (headers[name]) picked[name] = headers[name];
  }
  return picked;
}

async function pollStates(force = false) {
  const now = Date.now();
  if (!force && now - lastPollAt < POLL_MS && Object.keys(stateById).length) return stateById;
  if (pollPromise) return pollPromise;

  pollPromise = (async () => {
    const states = await haFetch('/api/states');
    const next = {};
    for (const item of states || []) {
      if (ENTITY_ID_SET.has(item.entity_id)) next[item.entity_id] = item;
    }
    stateById = next;
    lastPollAt = Date.now();
    lastError = '';
    return stateById;
  })().catch(error => {
    lastError = error.message;
    throw error;
  }).finally(() => {
    pollPromise = null;
  });

  return pollPromise;
}

function entity(id) {
  return stateById[id] || null;
}

function state(id, fallback = 'unknown') {
  return entity(id)?.state ?? fallback;
}

function attr(id, name, fallback = null) {
  const value = entity(id)?.attributes?.[name];
  return value === undefined || value === null ? fallback : value;
}

function isOn(id) {
  return state(id, 'off') === 'on';
}

function numberState(id, fallback = null) {
  const value = Number.parseFloat(state(id, ''));
  return Number.isFinite(value) ? value : fallback;
}

function numberAttr(id, name, fallback = null) {
  const value = Number.parseFloat(attr(id, name, ''));
  return Number.isFinite(value) ? value : fallback;
}

function round(value, places = 0) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function titleCase(value) {
  return String(value || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());
}

function isValidState(value) {
  return value !== undefined && value !== null && !['', 'unknown', 'unavailable', 'none'].includes(String(value));
}

function textState(id, fallback = '--') {
  const value = state(id, '');
  return isValidState(value) ? String(value) : fallback;
}

// A config value pointing at a reading. Accepts a bare entity id, an
// { entity, attribute } pair, or an array of either that is tried in order so a
// card can fall back from a dedicated sensor to a climate entity's attribute.
function specNumber(spec, places = 1) {
  if (spec === undefined || spec === null || spec === '') return null;
  if (Array.isArray(spec)) {
    for (const candidate of spec) {
      const value = specNumber(candidate, places);
      if (value !== null) return value;
    }
    return null;
  }
  if (typeof spec === 'object') {
    if (!spec.entity) return null;
    const value = spec.attribute
      ? numberAttr(spec.entity, spec.attribute)
      : numberState(spec.entity);
    return round(value, places);
  }
  return round(numberState(spec), places);
}

function specText(spec, fallback = '') {
  if (!spec) return fallback;
  if (Array.isArray(spec)) {
    for (const candidate of spec) {
      const value = specText(candidate, '');
      if (isValidState(value)) return value;
    }
    return fallback;
  }
  if (typeof spec === 'object') {
    if (!spec.entity) return fallback;
    const value = spec.attribute
      ? attr(spec.entity, spec.attribute, '')
      : state(spec.entity, '');
    return isValidState(value) ? String(value) : fallback;
  }
  return textState(spec, fallback);
}

// The `extra` line under a room's temperature. Either a literal string or one
// of the shapes documented in docs/configuration.md.
function roomExtra(spec, context) {
  if (!spec) return '';
  if (typeof spec === 'string') return spec;
  if (spec.type === 'comfortStatus') return context.comfort?.status || '';
  if (spec.type === 'statusPanel') return context.status?.status || '';
  if (spec.hvacModeLabel) return hvacModeLabel(state(spec.entity, 'unknown'));
  if (spec.entity) return specText(spec, spec.fallback || '');
  return '';
}

// An optional second reading that shares a room card's slot. While its
// visibleWhen rule matches, the card splits in two: the room on top and the
// companion below. Hidden (and absent from the payload) otherwise, so an
// unknown or unavailable visibility entity fails closed to the full card.
function roomCompanion(source, context) {
  if (!isPlainObject(source) || !source.temp) return null;
  if (!companionVisible({ visibleWhen: visibilityRule(source.visibleWhen) })) return null;
  return {
    label: String(source.label || 'Companion').slice(0, 24),
    temp: specNumber(source.temp, 1),
    humidity: specNumber(source.humidity, 1),
    battery: source.battery ? specNumber(source.battery, 0) : null,
    extra: roomExtra(source.extra, context)
  };
}

function buildRoom(room, context) {
  const card = {
    id: room.id,
    label: room.label,
    temp: specNumber(room.temp, 1),
    humidity: specNumber(room.humidity, 1),
    battery: room.battery ? specNumber(room.battery, 0) : null,
    extra: roomExtra(room.extra, context)
  };

  const companion = roomCompanion(room.companion, context);
  if (companion) card.companion = companion;

  if (room.miniStatus) {
    const mode = specText(room.miniStatus.mode, '');
    card.miniStatus = {
      fan: miniFanLabel(mode, specText(room.miniStatus.fan, '')),
      compressor: miniActionLabel(specText(room.miniStatus.action, ''))
    };
  }

  return card;
}

function hvacModeLabel(value) {
  const text = String(value || '');
  const labels = {
    heat_cool: 'Auto temp',
    cool: 'Cooling',
    heat: 'Heating',
    off: 'Off',
    auto: 'Auto',
    dry: 'Dry',
    fan_only: 'Fan only'
  };
  return labels[text] || titleCase(text);
}

function miniFanLabel(hvacMode, fanMode) {
  const mode = String(hvacMode || '');
  if (mode === 'off') return 'Off';
  if (!isValidState(fanMode)) return hvacModeLabel(mode);
  const text = String(fanMode || '').toLowerCase();
  const labels = {
    auto: 'Auto',
    quiet: 'Quiet',
    low: 'Low',
    medium_low: 'Med Lo',
    medium: 'Med',
    medium_high: 'Med Hi',
    high: 'High',
    turbo: 'Turbo'
  };
  return labels[text] || titleCase(text).replace('Medium', 'Med').replace('Low', 'Lo').replace('High', 'Hi');
}

function miniActionLabel(value) {
  const text = String(value || '');
  const labels = {
    off: 'Off',
    idle: 'Idle',
    cool: 'Cool',
    cooling: 'Cool',
    heat: 'Heat',
    heating: 'Heat',
    dry: 'Dry',
    drying: 'Dry',
    dehumidify: 'Dry',
    fan_only: 'Fan'
  };
  return labels[text] || titleCase(text);
}

function durationSeconds(value) {
  const parts = String(value || '').split(':').map(part => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some(part => !Number.isFinite(part))) return null;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function secondsLabel(seconds) {
  if (!Number.isFinite(seconds)) return '';
  if (seconds <= 0) return '';
  const minutes = Math.ceil(seconds / 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} hr ${rest} min left` : `${hours} hr left`;
  }
  return `${minutes} min left`;
}

function remainingLabel(value) {
  return secondsLabel(durationSeconds(value));
}

function timerRemainingSeconds(entityId) {
  if (state(entityId) === 'active') {
    const finishesAt = Date.parse(attr(entityId, 'finishes_at', ''));
    if (Number.isFinite(finishesAt)) {
      return Math.max(0, Math.ceil((finishesAt - Date.now()) / 1000));
    }
  }
  return durationSeconds(attr(entityId, 'remaining', ''));
}

function timerInfo(label, entityId) {
  const remainingSeconds = timerRemainingSeconds(entityId);
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return null;
  const duration = durationSeconds(attr(entityId, 'duration', ''));
  const totalSeconds = Number.isFinite(duration) && duration > 0 ? duration : remainingSeconds;
  return {
    label,
    remainingSeconds,
    totalSeconds,
    remaining: secondsLabel(remainingSeconds),
    progress: Math.max(0, Math.min(1, remainingSeconds / totalSeconds))
  };
}

function timerDetail(label, entityId) {
  const timer = timerInfo(label, entityId);
  return timer?.remaining ? `${label}: ${timer.remaining}` : label;
}

function cameraConfig(slug) {
  return CAMERAS.find(camera => camera.slug === slug) || null;
}

function cameraSummary(camera) {
  const source = entity(camera.sourceEntity);
  const sourceState = state(camera.sourceEntity, 'unknown');
  const snapshotAvailable = Boolean(source?.attributes?.entity_picture);
  const batteryLevel = camera.ignoreBatteryLevel ? null : Number.parseFloat(source?.attributes?.battery_level);
  const batteryLow = camera.powerLabel || !camera.batteryEntity ? false : isOn(camera.batteryEntity);
  const temp = camera.tempEntity ? round(numberState(camera.tempEntity), 0) : null;
  const motion = state(camera.motionEntity, 'off');
  const motionEnabled = state(camera.motionSwitch, 'unknown');
  const battery = camera.powerLabel ||
    (Number.isFinite(batteryLevel)
      ? `${Math.round(batteryLevel)}%`
      : camera.batteryEntity
        ? batteryLow ? 'Low' : 'OK'
        : '');

  return {
    slug: camera.slug,
    label: camera.label,
    snapshotUrl: `/camera/${camera.slug}/snapshot.jpg`,
    liveUrl: `/live/${camera.slug}`,
    clipsUrl: `/clips/${camera.slug}`,
    sourceEntity: camera.sourceEntity,
    snapshotAvailable,
    battery,
    powerLabel: camera.powerLabel || '',
    batteryLow,
    motion,
    motionEnabled,
    temp: camera.tempEntity && temp !== null ? `${temp} F` : '',
    state: sourceState
  };
}

function cameraNeedsBlinkReload(camera) {
  return camera.state === 'unavailable' || camera.state === 'unknown' || !camera.snapshotAvailable;
}

function camerasState() {
  const cameras = CAMERAS.map(cameraSummary);
  return {
    ok: !lastError,
    error: lastError,
    updatedAt: new Date(lastPollAt || Date.now()).toISOString(),
    alarm: {
      entityId: CAMERA_PANEL.alarmEntity || '',
      state: CAMERA_PANEL.alarmEntity ? state(CAMERA_PANEL.alarmEntity, 'unknown') : 'unknown'
    },
    liveProxy: CAMERA_PANEL.liveProxyEntity ? state(CAMERA_PANEL.liveProxyEntity, 'unknown') : 'unknown',
    snapshotIssue: cameras.some(cameraNeedsBlinkReload),
    cameras
  };
}

function modeSummary() {
  const mode = PANEL.mode || {};
  const maintenance = (PANEL.settings || {}).maintenance || {};

  // Ahead of every other branch: while the unit is being serviced the panel
  // should say so rather than reporting the idle system as comfortable.
  if (maintenance.entity && isOn(maintenance.entity)) {
    return {
      type: 'maintenance',
      label: maintenance.modeLabel || 'Maintenance',
      detail: maintenance.modeDetail || 'HVAC held for service'
    };
  }

  if (mode.automationEnabled && state(mode.automationEnabled, 'on') === 'off') {
    return { type: 'paused', label: 'Paused', detail: 'Automation disabled' };
  }
  if (mode.thermostatUnavailable && isOn(mode.thermostatUnavailable)) {
    return { type: 'offline', label: 'Offline', detail: 'Active thermostat unavailable' };
  }
  if (mode.airflowBoostTimer && state(mode.airflowBoostTimer, 'idle') === 'active') {
    return {
      type: 'balance',
      label: 'Balancing',
      detail: timerDetail('Airflow boost', mode.airflowBoostTimer),
      timer: timerInfo('Airflow', mode.airflowBoostTimer)
    };
  }
  if (mode.dryAssistTimer && state(mode.dryAssistTimer, 'idle') === 'active') {
    return {
      type: 'dry',
      label: 'Dry assist',
      detail: timerDetail('Dry assist', mode.dryAssistTimer),
      timer: timerInfo('Drying', mode.dryAssistTimer)
    };
  }
  if (mode.postDryFanTimer && state(mode.postDryFanTimer, 'idle') === 'active') {
    return {
      type: 'fan',
      label: 'Circulating',
      detail: timerDetail('Coil dry fan', mode.postDryFanTimer),
      timer: timerInfo('Fan', mode.postDryFanTimer)
    };
  }

  const operatingState = mode.operatingState ? state(mode.operatingState, '') : '';
  const miniMode = mode.miniMode ? state(mode.miniMode, '') : '';
  const miniAction = mode.action ? state(mode.action, '') : '';

  if (miniMode === 'dry' || ['dry', 'drying', 'dehumidify'].includes(miniAction)) {
    return { type: 'dry', label: 'Dry assist', detail: 'Drying house air' };
  }
  if (mode.heatDemand && isOn(mode.heatDemand)) {
    return { type: 'heat', label: 'Heating', detail: 'Warming the house' };
  }
  if (mode.coolDemand && isOn(mode.coolDemand) && mode.humidityDemand && isOn(mode.humidityDemand)) {
    return { type: 'cool', label: 'Humidity cooling', detail: 'Cooling with RH bias' };
  }
  if (mode.coolDemand && isOn(mode.coolDemand)) {
    return { type: 'cool', label: 'Cooling', detail: 'Cooling the house' };
  }
  if ((mode.heatingStates || []).includes(operatingState)) {
    return { type: 'heat', label: 'Heating', detail: 'Warming the house' };
  }
  if ((mode.coolingStates || []).includes(operatingState)) {
    return { type: 'cool', label: 'Cooling', detail: 'Cooling the house' };
  }
  if (miniMode === 'fan_only' || ['fan', 'fan_only'].includes(miniAction)) {
    return { type: 'fan', label: 'Circulating', detail: 'Fan only' };
  }
  return { type: 'hold', label: 'Comfort OK', detail: 'Inside comfort band' };
}

function comfortSummary() {
  const config = PANEL.comfort || {};
  const heat = config.heatTarget ? round(numberState(config.heatTarget), 0) : null;
  const cool = config.coolTarget ? round(numberState(config.coolTarget), 0) : null;
  const holdActive = config.holdActive ? isOn(config.holdActive) : false;
  const scheduleActive = config.scheduleEnabled ? isOn(config.scheduleEnabled) : false;
  const period = config.schedulePeriod ? state(config.schedulePeriod, 'off') : 'off';
  const profile = config.scheduleProfile ? state(config.scheduleProfile, '') : '';

  let status = 'Thermostat range';
  if (holdActive) {
    status = 'Temporary hold';
  } else if (scheduleActive && ['day', 'night'].includes(period)) {
    status = `${titleCase(profile)} schedule`;
  }

  return {
    heat,
    cool,
    center: heat !== null && cool !== null ? round((heat + cool) / 2, 1) : null,
    holdActive,
    scheduleActive,
    period,
    profile,
    status
  };
}

function layoutNumber(value, fallback, minimum, maximum) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(minimum, Math.min(maximum, numeric));
}

function layoutColor(value, fallback) {
  const color = String(value || '');
  return /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
}

// The original Frameo dashboard is native SVG rather than a collection of
// Lovelace cards. These are its addressable SVG regions. Keeping the geometry
// in config makes the visual builder faithfully load the complete panel while
// preserving its existing buttons, live values, and entity bindings.
const NATIVE_LAYOUT_DEFAULTS = [
  { id: 'topCard0', title: 'Blink system', x: 24, y: 20, w: 230, h: 112 },
  { id: 'topCard1', title: 'Current mode', x: 270, y: 20, w: 230, h: 112 },
  { id: 'topCard2', title: 'Comfort band', x: 516, y: 20, w: 230, h: 112 },
  { id: 'topCard3', title: 'Outside', x: 762, y: 20, w: 230, h: 112 },
  { id: 'topCard4', title: 'HA box', x: 1008, y: 20, w: 248, h: 112 },
  { id: 'roomsPanel', title: 'Rooms & thermostats', x: 24, y: 156, w: 776, h: 620 },
  { id: 'btnBalance', title: 'Balance rooms', parent: 'roomsPanel', x: 24, y: 532, w: 226, h: 70 },
  { id: 'btnAlarms', title: 'Smoke & CO alarms', parent: 'roomsPanel', x: 275, y: 532, w: 226, h: 70 },
  { id: 'btnSilence', title: 'Smoke alarm status', parent: 'roomsPanel', x: 526, y: 532, w: 226, h: 70 },
  { id: 'controls', title: 'Family target & controls', x: 824, y: 156, w: 432, h: 620 }
];

function configuredNativeLayoutCards() {
  const saved = isPlainObject(PANEL.layout?.nativeCards) ? PANEL.layout.nativeCards : {};
  return NATIVE_LAYOUT_DEFAULTS.map(definition => {
    const card = isPlainObject(saved[definition.id]) ? saved[definition.id] : {};
    return {
      ...definition,
      baseW: definition.w,
      baseH: definition.h,
      title: String(card.title || definition.title),
      x: layoutNumber(card.x, definition.x, 0, 1280),
      y: layoutNumber(card.y, definition.y, 0, 800),
      w: layoutNumber(card.w, definition.w, 34, 1400),
      h: layoutNumber(card.h, definition.h, 28, 1400)
    };
  });
}

function configuredLayoutCards() {
  const layout = PANEL.layout || {};
  const cards = Array.isArray(layout.cards) ? layout.cards : [];
  return cards.slice(0, 30).map((card, index) => ({
    id: String(card.id || `layout-${index}`).replace(/[^a-zA-Z0-9_-]/g, '-'),
    // `entity` was the v0.7.4 name. Keep it readable, but make new cards
    // explicit about whether they display information or perform an action.
    type: card.type === 'text' ? 'text' : card.type === 'action' ? 'action' : 'display',
    title: String(card.title || 'Panel card'),
    entity: card.entity || '',
    attribute: card.attribute || '',
    subEntity: card.subEntity || '',
    subAttribute: card.subAttribute || '',
    content: String(card.content || ''),
    // Undefined means "use the entity's unit_of_measurement"; an explicit
    // string (including '') overrides it.
    unit: typeof card.unit === 'string' ? card.unit : undefined,
    action: isPlainObject(card.action) ? {
      service: String(card.action.service || ''),
      data: isPlainObject(card.action.data) ? card.action.data : {},
      confirm: modalSettings(card.action.confirm, {
        title: String(card.title || 'Run action?'),
        body: 'Run this Home Assistant action now?',
        confirmLabel: 'Run action'
      }),
      success: modalSettings(card.action.success, {
        title: String(card.title || 'Action complete'),
        body: 'Home Assistant accepted the action.'
      }),
      failure: modalSettings(card.action.failure, {
        enabled: true,
        title: String(card.title || 'Action failed'),
        body: ''
      })
    } : null,
    x: layoutNumber(card.x, 780, 0, 1240),
    y: layoutNumber(card.y, 90 + index * 145, 0, 760),
    w: layoutNumber(card.w, 220, 70, 500),
    h: layoutNumber(card.h, 132, 48, 500),
    background: layoutColor(card.background, '#102131'),
    accent: layoutColor(card.accent, '#38bdf8'),
    textColor: layoutColor(card.textColor, '#ffffff'),
    titleSize: layoutNumber(card.titleSize, 18, 8, 48),
    valueSize: layoutNumber(card.valueSize, 38, 10, 96),
    portrait: isPlainObject(card.portrait) ? card.portrait : {}
  }));
}

// Generic cards may point at any entity or attribute, so values are not
// guaranteed to be scalars: lists, objects, and booleans need readable text.
function layoutValueText(entityId, attribute, unit, fallback) {
  if (!entityId) return fallback;
  if (!attribute) {
    const value = state(entityId, '');
    if (!isValidState(value)) return fallback;
    const suffix = unit === undefined ? attr(entityId, 'unit_of_measurement', '') : unit;
    return suffix ? `${value}${/^[°%]/.test(suffix) ? '' : ' '}${suffix}` : String(value);
  }
  const value = attr(entityId, attribute, null);
  if (value === null || value === '') return fallback;
  let text;
  if (Array.isArray(value)) text = value.map(item => (isPlainObject(item) ? JSON.stringify(item) : String(item))).join(', ');
  else if (isPlainObject(value)) text = JSON.stringify(value);
  else text = String(value);
  if (!text) return fallback;
  return unit ? `${text}${/^[°%]/.test(unit) ? '' : ' '}${unit}` : text;
}

function layoutCardSummary() {
  return configuredLayoutCards().map(card => {
    if (card.type === 'text') return { id: card.id, value: card.content, secondary: '' };
    if (card.type === 'action') {
      // An action button's optional entity is a status line (e.g. the light
      // or script it drives), shown under the button caption.
      return {
        id: card.id,
        value: card.content || 'Tap to run',
        secondary: layoutValueText(card.entity, card.attribute, card.unit, '')
          || layoutValueText(card.subEntity, card.subAttribute, undefined, '')
      };
    }
    return {
      id: card.id,
      value: layoutValueText(card.entity, card.attribute, card.unit, '--'),
      secondary: layoutValueText(card.subEntity, card.subAttribute, undefined, '')
    };
  });
}

function layoutCardMarkup() {
  return configuredLayoutCards().map(card => `
    <g id="layoutCard-${escapeHtml(card.id)}" class="layout-card${card.type === 'action' ? ' button layout-action-card' : ''}"${card.type === 'action' ? ` data-layout-action-id="${escapeHtml(card.id)}" data-action="layout-${escapeHtml(card.id)}"` : ''} transform="translate(${card.x} ${card.y})">
      <rect width="${card.w}" height="${card.h}" rx="8" fill="${card.background}" stroke="rgba(255,255,255,0.12)"/>
      <rect width="${card.w}" height="4" rx="2" fill="${card.accent}"/>
      <text x="18" y="${Math.min(card.h - 28, 34)}" fill="${card.textColor}" font-size="${card.titleSize}" font-weight="700">${escapeHtml(card.title)}</text>
      <text id="layoutValue-${escapeHtml(card.id)}" x="18" y="${Math.min(card.h - 10, Math.max(62, card.titleSize + card.valueSize + 18))}" fill="${card.textColor}" font-size="${card.valueSize}" font-weight="850">${card.type === 'action' ? 'Tap to run' : '--'}</text>
      <text id="layoutSecondary-${escapeHtml(card.id)}" x="18" y="${card.h - 14}" fill="rgba(248,250,252,0.68)" font-size="${Math.max(10, Math.round(card.titleSize * 0.75))}" font-weight="650"></text>
    </g>`).join('');
}

function dashboardState() {
  const metrics = PANEL.metrics || {};
  const thermostats = PANEL.thermostats || {};
  const primary = thermostats.primary || {};
  const mini = thermostats.mini || {};

  const comfort = comfortSummary();
  const status = statusSummary();

  const primaryTemp = specNumber(
    [primary.tempEntity, primary.entity && { entity: primary.entity, attribute: 'current_temperature' }]
      .filter(Boolean),
    1
  );
  const miniSplitTemp = mini.entity
    ? specNumber({ entity: mini.entity, attribute: 'current_temperature' }, 1)
    : null;
  const miniAction = metrics.action ? state(metrics.action, 'unknown') : 'unknown';
  const avgTemp = specNumber([metrics.averageTemp, metrics.roomTemp].filter(Boolean), 1);

  const rooms = (PANEL.rooms || []).map(room => buildRoom(room, { comfort, status }));

  return {
    ok: !lastError,
    error: lastError,
    updatedAt: new Date(lastPollAt || Date.now()).toISOString(),
    mode: modeSummary(),
    comfort,
    metrics: {
      roomTemp: specNumber(metrics.roomTemp, 1),
      roomHumidity: specNumber(metrics.roomHumidity, 1),
      averageTemp: avgTemp,
      outsideTemp: specNumber(metrics.outsideTemp, 0),
      cpuTemp: specNumber(metrics.cpuTemp, 0),
      ddrTemp: specNumber(metrics.ddrTemp, 0),
      ramUsed: specNumber(metrics.ramUsed, 0),
      cpuLoad: specNumber(metrics.cpuLoad, 2),
      diskUsed: specNumber(metrics.diskUsed, 0),
      greeAction: miniAction,
      ecobeeTemp: primaryTemp,
      miniSplitTemp,
      miniSplitMode: mini.entity ? attr(mini.entity, 'hvac_mode', state(mini.entity, 'unknown')) : 'unknown',
      ecobeeMode: primary.entity ? attr(primary.entity, 'hvac_mode', state(primary.entity, 'unknown')) : 'unknown'
    },
    alarm: {
      entityId: CAMERA_PANEL.alarmEntity || '',
      state: CAMERA_PANEL.alarmEntity ? state(CAMERA_PANEL.alarmEntity, 'unknown') : 'unknown'
    },
    balance: { ...balanceAvailability(), companion: companionState() },
    alarmPanel: alarmPanelSummary(),
    rooms,
    sock: status,
    settings: settingsSummary(),
    layoutCards: layoutCardSummary()
  };
}

// Backs the optional /hvac-settings page. Every field is null when the
// matching entity is not configured, and the page hides that control.
function settingsSummary() {
  const settings = PANEL.settings || {};
  const maintenance = settings.maintenance || {};
  const humidity = settings.humidityCooling || {};
  const season = settings.seasonalMode || {};
  const options = (Array.isArray(season.options) ? season.options : []).map(option => option.value);
  const current = season.entity ? state(season.entity, '') : '';

  return {
    maintenanceMode: maintenance.entity ? isOn(maintenance.entity) : null,
    humidityCoolingEnabled: humidity.entity ? isOn(humidity.entity) : null,
    seasonalMode: options.includes(current) ? current : (options[0] || ''),
    furnaceGuardActive: season.furnaceGuard ? isOn(season.furnaceGuard) : null
  };
}

// The optional side widget. Named `statusPanel` in config; the /state payload
// still exposes it as `sock` so existing clients keep working.
function statusSummary() {
  const config = PANEL.statusPanel || {};
  const heart = specNumber(config.heart, 0);
  const oxygen = specNumber(config.oxygen, 0);
  const oxygenAverage = specNumber(config.oxygenAverage, 0);
  const battery = specNumber(config.battery, 0);
  const remaining = specNumber(config.remaining, 0);
  const signal = specNumber(config.signal, 0);
  const skinTemp = specNumber(config.skinTemp, 1);
  const sleep = config.sleep ? textState(config.sleep, '') : '';
  const charging = config.charging ? isOn(config.charging) : false;
  const sockOff = config.sockOff ? isOn(config.sockOff) : false;
  const disconnected = config.disconnected ? isOn(config.disconnected) : false;
  const alert = (config.alerts || []).some(isOn);

  let status = 'Standing by';
  if (alert) status = 'Alert';
  else if (disconnected) status = 'Disconnected';
  else if (sockOff) status = 'Sock off';
  else if (charging) status = 'Charging';
  else if (isValidState(sleep)) status = titleCase(sleep);
  else if (heart !== null || oxygen !== null) status = 'Monitoring';

  return {
    status,
    alert,
    charging,
    sockOff,
    disconnected,
    heart,
    oxygen,
    oxygenAverage,
    battery,
    remaining,
    signal,
    skinTemp
  };
}

function balanceAvailability() {
  const config = PANEL.balance || {};
  const mode = PANEL.mode || {};
  const operatingState = mode.operatingState ? state(mode.operatingState, 'unknown') : 'unknown';
  const miniMode = mode.miniMode ? state(mode.miniMode, 'unknown') : 'unknown';
  const miniAction = mode.action ? state(mode.action, 'unknown') : 'unknown';
  const manualOverride = config.manualOverrideTimer ? state(config.manualOverrideTimer, 'idle') : 'idle';
  const focusZone = config.focusZone ? state(config.focusZone, 'unknown') : 'unknown';
  const focusRooms = config.focusRooms || [];
  const validFocus = focusRooms.includes(focusZone);
  const activeDemand = (config.activeStates || []).includes(operatingState);
  const dryAssist = miniMode === 'dry' || ['dry', 'drying', 'dehumidify'].includes(miniAction);
  const reasons = [];

  if (!activeDemand && dryAssist) {
    reasons.push('Dry assist is active; Balance Rooms waits for active heating or cooling.');
  } else if (!activeDemand) {
    reasons.push('Balance Rooms only runs while the mini split is actively heating or cooling.');
  }
  if (miniMode === 'fan_only') reasons.push('The mini split is already in fan-only mode.');
  if (manualOverride !== 'idle') reasons.push('A manual airflow override is still active.');
  if (!validFocus) reasons.push('There is not a room that needs an airflow boost right now.');

  return {
    canRun: reasons.length === 0,
    reason: reasons[0] || 'Ready to balance rooms.',
    detail: activeDemand
      ? `Focus room: ${validFocus ? focusZone : 'none'}`
      : dryAssist
        ? `Gree is drying air, not cooling. Focus room: ${validFocus ? focusZone : 'none'}`
      : `Current HVAC state: ${operatingState.replace(/_/g, ' ') || 'idle'}`,
    operatingState,
    focusZone,
    manualOverride
  };
}

// An optional companion button that shares the Balance Rooms slot. While its
// visibleWhen entity matches, Balance shrinks to half width and the companion
// takes the other half; otherwise Balance keeps the whole slot. It is generic:
// one configured service, an optional visibility rule, and an optional status
// entity (a state plus a human-readable reason attribute) that decides whether
// a tap is allowed and what the button says. It never carries a service the
// browser could substitute: the server resolves it, as for every other action.
function balanceCompanionConfig() {
  const source = PANEL.balance?.companion;
  if (!isPlainObject(source)) return null;
  const action = isPlainObject(source.action) ? source.action : {};
  if (!action.service) return null;
  const label = String(source.label || 'Action').slice(0, 24);
  return {
    label,
    color: layoutColor(source.color, '#d97706'),
    activeColor: layoutColor(source.activeColor, '#ea580c'),
    visibleWhen: visibilityRule(source.visibleWhen),
    statusEntity: String(source.statusEntity || ''),
    readyStates: stringList(source.readyStates).length ? stringList(source.readyStates) : ['ready'],
    activeStates: stringList(source.activeStates).length ? stringList(source.activeStates) : ['running', 'on', 'active'],
    reasonAttribute: String(source.reasonAttribute || 'reason'),
    remainingAttribute: String(source.remainingAttribute || 'minutes_left'),
    action: {
      service: String(action.service),
      data: isPlainObject(action.data) ? action.data : {},
      confirm: modalSettings(action.confirm, { title: `${label}?`, body: '', confirmLabel: 'Run' }),
      success: modalSettings(action.success, { title: label, body: 'Home Assistant accepted the action.' }),
      failure: modalSettings(action.failure, { enabled: true, title: `${label} unavailable`, body: '' })
    }
  };
}

function stringList(value) {
  return (Array.isArray(value) ? value : (value === undefined || value === null || value === '' ? [] : [value])).map(String);
}

// The visibleWhen rule shared by the Balance companion and room companions.
function visibilityRule(source) {
  const when = isPlainObject(source) ? source : {};
  return { entity: String(when.entity || ''), state: stringList(when.state), notState: stringList(when.notState) };
}

// Hidden unless the visibility entity is in a listed state, so an unknown or
// unavailable entity fails closed. No rule at all means always visible.
function companionVisible(config) {
  const when = config.visibleWhen;
  if (!when.entity || (!when.state.length && !when.notState.length)) return true;
  const current = String(state(when.entity, 'unknown'));
  if (!isValidState(current)) return false;
  if (when.state.length && !when.state.includes(current)) return false;
  if (when.notState.length && when.notState.includes(current)) return false;
  return true;
}

function companionState() {
  const config = balanceCompanionConfig();
  if (!config) return { configured: false, visible: false };
  const status = config.statusEntity ? String(state(config.statusEntity, 'unknown')) : '';
  const active = Boolean(status) && config.activeStates.includes(status);
  // Tapping a running action stops it, so "active" is always actionable.
  const canAct = !config.statusEntity || config.readyStates.includes(status) || active;
  const reason = config.statusEntity ? String(attr(config.statusEntity, config.reasonAttribute, '') || '') : '';
  return {
    configured: true,
    visible: companionVisible(config),
    label: config.label,
    color: config.color,
    activeColor: config.activeColor,
    status,
    active,
    canAct,
    reason: reason || (canAct ? '' : `Not available right now (${status || 'unknown'}).`),
    minutesLeft: config.statusEntity ? numberAttr(config.statusEntity, config.remainingAttribute, null) : null
  };
}

// What the page script needs: wording and modal policy, never the service.
function companionClientConfig() {
  const config = balanceCompanionConfig();
  if (!config) return null;
  return { label: config.label, confirm: config.action.confirm, success: config.action.success, failure: config.action.failure };
}

function modalSettings(value, fallback = {}) {
  const source = isPlainObject(value) ? value : {};
  return {
    enabled: source.enabled === undefined ? fallback.enabled === true : source.enabled === true,
    title: String(source.title || fallback.title || ''),
    body: String(source.body || fallback.body || ''),
    confirmLabel: String(source.confirmLabel || fallback.confirmLabel || 'Continue')
  };
}

// Balance Rooms started as a fixed script action. Keep that default compatible,
// but let the native SVG card own a safe service and modal policy in config.
function balanceActionConfig() {
  const configured = isPlainObject(PANEL.layout?.nativeCards?.btnBalance?.action)
    ? PANEL.layout.nativeCards.btnBalance.action
    : {};
  const legacy = isPlainObject((PANEL.actions || {}).assist) ? PANEL.actions.assist : {};
  return {
    service: String(configured.service || legacy.service || ''),
    data: isPlainObject(configured.data) ? configured.data : (isPlainObject(legacy.data) ? legacy.data : {}),
    requireReady: configured.requireReady !== false,
    confirm: modalSettings(configured.confirm, {
      title: 'Balance Rooms?',
      body: 'Run the configured airflow-balance action now?',
      confirmLabel: 'Run balance'
    }),
    success: modalSettings(configured.success, {
      title: 'Balance Rooms',
      body: 'The balance action was sent to Home Assistant.'
    }),
    failure: modalSettings(configured.failure, {
      enabled: true,
      title: 'Balance Rooms unavailable',
      body: ''
    })
  };
}

// Generic action cards deliberately resolve their id on the server. The
// browser may choose a configured card, but it cannot substitute a different
// service or payload into the request.
function layoutActionConfig(id) {
  const card = configuredLayoutCards().find(item => item.type === 'action' && item.id === String(id || ''));
  if (!card || !card.action?.service) return null;
  return card.action;
}

// Turns a configured { service: "script.foo", data: {...} } into an HA call.
async function callConfiguredService(action, overrides = {}) {
  if (!action?.service) throw new Error('Action is not configured.');
  const [domain, service] = String(action.service).split('.');
  if (!domain || !service) throw new Error(`Invalid service: ${action.service}`);
  await haFetch(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
    method: 'POST',
    body: JSON.stringify({ ...(action.data || {}), ...overrides })
  });
}

// Smoke/CO rollup for the safety strip. Room list comes from
// panel.safetyPanel.rooms so this is not tied to one house's sensors.
function alarmPanelSummary() {
  const combine = ids => {
    const values = (ids || []).map(id => state(id, 'unknown'));
    if (!values.length) return 'na';
    if (values.includes('on')) return true;
    return values.every(value => value === 'off') ? false : null;
  };
  const rooms = ((PANEL.safetyPanel || {}).rooms || []).map(room => ({
    id: room.id,
    label: room.label,
    smoke: combine(room.smoke),
    co: room.co ? combine(Array.isArray(room.co) ? room.co : [room.co]) : 'na'
  }));
  return { anyActive: rooms.some(room => room.smoke === true || room.co === true), rooms };
}

async function adjustComfortBand(direction, moveBand) {
  const actions = PANEL.actions || {};
  const action = direction === 'down' ? actions.cooler : actions.warmer;
  if (!action?.service) throw new Error(`No ${direction === 'down' ? 'cooler' : 'warmer'} action is configured.`);

  if (!moveBand) {
    await callConfiguredService(action, { direction });
    return;
  }

  const comfort = PANEL.comfort || {};
  const heat = comfort.heatTarget ? numberState(comfort.heatTarget) : null;
  const cool = comfort.coolTarget ? numberState(comfort.coolTarget) : null;
  if (!Number.isFinite(heat) || !Number.isFinite(cool) || cool <= heat) {
    throw new Error('Comfort band is unavailable.');
  }

  const center = (heat + cool) / 2;
  const nextHeat = direction === 'down' ? (center - 1) - (cool - heat) : center + 1;
  const adjustment = nextHeat - heat;
  await callConfiguredService(action, {
    direction: adjustment >= 0 ? 'up' : 'down',
    step: Math.max(0.5, Math.abs(adjustment))
  });
}

async function callAction(name, options = {}) {
  const actions = PANEL.actions || {};

  if (name === 'blinkToggle') {
    const alarmEntity = CAMERA_PANEL.alarmEntity;
    if (!alarmEntity) throw new Error('No alarm entity is configured.');
    const armed = state(alarmEntity, 'unknown').startsWith('armed');
    await haFetch(`/api/services/alarm_control_panel/${armed ? 'alarm_disarm' : 'alarm_arm_away'}`, {
      method: 'POST',
      body: JSON.stringify({ entity_id: alarmEntity })
    });
    await pollStates(true).catch(() => {});
    return;
  }

  if (name === 'cooler') {
    await adjustComfortBand('down', Boolean(options.moveBand));
    return;
  }

  if (name === 'warmer') {
    await adjustComfortBand('up', Boolean(options.moveBand));
    return;
  }

  if (name === 'maintenanceModeSet') {
    const maintenance = (PANEL.settings || {}).maintenance || {};
    const enabled = Boolean(options.enabled);
    const service = enabled ? maintenance.startService : maintenance.stopService;
    if (!service) throw new Error('No maintenance mode service is configured.');
    await callConfiguredService({ service });
    // The confirmation modal closes on the response, so refresh eagerly rather
    // than letting the row sit on its old value until the next poll.
    await pollStates(true).catch(() => {});
    return;
  }

  if (name === 'humidityCoolingToggle') {
    const entity = (PANEL.settings || {}).humidityCooling?.entity;
    if (!entity) throw new Error('No humidity-biased cooling entity is configured.');
    await haFetch('/api/services/input_boolean/toggle', {
      method: 'POST',
      body: JSON.stringify({ entity_id: entity })
    });
    return;
  }

  if (name === 'seasonModeSet') {
    const season = (PANEL.settings || {}).seasonalMode || {};
    if (!season.entity) throw new Error('No seasonal mode entity is configured.');
    const allowed = (Array.isArray(season.options) ? season.options : []).map(option => option.value);
    const mode = String(options.mode || '');
    if (!allowed.includes(mode)) throw new Error(`Invalid seasonal mode: ${mode}`);
    await haFetch('/api/services/input_select/select_option', {
      method: 'POST',
      body: JSON.stringify({ entity_id: season.entity, option: mode })
    });
    return;
  }

  if (name === 'assist') {
    const action = balanceActionConfig();
    if (action.requireReady) {
      const availability = balanceAvailability();
      if (!availability.canRun) {
        const error = new Error(`${availability.reason} ${availability.detail}.`);
        error.statusCode = 409;
        throw error;
      }
    }
    if (!action.service) throw new Error('No Balance Rooms action is configured.');
    await callConfiguredService(action);
    return;
  }

  if (name === 'balanceCompanion') {
    const config = balanceCompanionConfig();
    if (!config) throw new Error('No Balance companion action is configured.');
    await pollStates(true);
    const companion = companionState();
    if (typeof options.expectedActive === 'boolean' && options.expectedActive !== companion.active) {
      const error = new Error('The action status changed. Check the button and tap again.');
      error.statusCode = 409;
      throw error;
    }
    // Enforced here as well as in the browser, like the Balance readiness
    // guard: a hidden or unavailable button cannot be triggered by a crafted
    // request. The /action route refreshes state afterwards.
    if (!companion.visible || !companion.canAct) {
      const error = new Error(companion.visible ? companion.reason : `${config.label} is not available right now.`);
      error.statusCode = 409;
      throw error;
    }
    await callConfiguredService(config.action);
    return;
  }

  if (name === 'layoutCard') {
    const action = layoutActionConfig(options.id);
    if (!action) throw new Error('This action card is not configured.');
    await callConfiguredService(action);
    return;
  }

  if (name === 'reset' || name === 'silenceAlarm') {
    if (!actions[name]?.service) throw new Error(`No ${name} action is configured.`);
    await callConfiguredService(actions[name]);
    return;
  }

  throw new Error(`Unsupported action: ${name}`);
}

async function refreshCameraSnapshot(slug) {
  const camera = cameraConfig(slug);
  if (!camera) throw new Error(`Unknown camera: ${slug}`);
  const template = CAMERA_PANEL.snapshotRefreshPath
    || '/api/blink_liveview_proxy/cameras/{slug}/snapshot-refresh';
  await haFetch(template.replace('{slug}', encodeURIComponent(slug)), {
    method: 'POST',
    body: JSON.stringify({})
  });
  await pollStates(true).catch(() => {});
  return cameraSummary(camera);
}

// The proxy restart request is written to a temporary file and renamed, so the
// watching .path unit never sees a half-written request.
function spoolWrite(target, body, unitName) {
  const tmp = target + '.tmp';
  try {
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, target);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`Spool directory ${path.dirname(target)} does not exist \u2014 install the ${unitName} systemd units (see ops/systemd/).`);
    }
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      throw new Error(`Cannot write ${target} \u2014 check the ${unitName} spool directory is writable by the panel's service user.`);
    }
    throw error;
  }
}

async function blinkProxyStatus() {
  if (!BLINK_OPS.proxyStatusUrl) return { ok: false, error: 'not configured' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(BLINK_OPS.proxyStatusUrl, { signal: controller.signal });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const body = await response.json();
    return { ok: true, ...body };
  } catch (error) {
    return { ok: false, error: error.message || 'request failed' };
  } finally {
    clearTimeout(timeout);
  }
}

function triggerBlinkProxyRestart() {
  if (!BLINK_OPS.proxyRestartSpool) throw new Error('Proxy restart is not configured.');
  spoolWrite(BLINK_OPS.proxyRestartSpool, String(Date.now() / 1000), 'blink-liveview-proxy-restart');
}

async function restartBlinkProxyAndWait(timeoutMs) {
  const before = await blinkProxyStatus();
  const startedAt = before.ok ? before.process_started_at : 0;
  try {
    triggerBlinkProxyRestart();
  } catch (error) {
    return { ok: false, error: error.message };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const status = await blinkProxyStatus();
    if (status.ok && status.process_started_at > startedAt) return { ok: true };
  }
  return { ok: false, error: 'restart did not complete in time' };
}

// Whether the live view proxy is stale enough that reopening the Cameras page
// should trigger an automatic restart, independent of the dot-color health
// check the token modal uses (that one also flags a maxed-out watchdog attempt
// count, which an auto-restart here would just add to). A proxy that is
// starting up, signing in or deliberately signed out is not stale: a restart
// cannot help any of them, and one destroys an in-flight 2FA challenge.
// An unknown auth_state or a missing field (older proxy) counts as before.
// The Cameras page mirrors this in proxyLooksStaleForRestart(); keep them in step.
function proxyNeedsAutoRestart(proxy) {
  if (!proxy.ok) return true;
  if (proxy.auth_state === 'authenticating' || proxy.auth_state === 'waiting_for_pin') return false;
  const uptime = proxy.process_uptime_seconds;
  if (Number.isFinite(uptime) && uptime >= 0 && uptime < PROXY_STARTUP_GRACE_SECONDS) return false;
  if (proxy.ready === false) return proxy.auth_state !== 'idle';
  if (Number.isFinite(proxy.token_seconds_remaining) && proxy.token_seconds_remaining <= 0) return true;
  return false;
}

// Cooldown-gated, separate from the manual "Restart Proxy" button, which
// always runs immediately.
const AUTO_PROXY_RESTART_COOLDOWN_MS = 5 * 60 * 1000;
// A stale verdict must still hold this long after the first look before the
// proxy is restarted, so one bad sample never acts on its own.
const AUTO_PROXY_RESTART_RECHECK_MS = 12000;
// A restarted proxy reports ready:false until its startup login finishes.
// The Cameras page script interpolates this constant rather than copying it.
const PROXY_STARTUP_GRACE_SECONDS = 90;
let lastAutoProxyRestartAt = 0;
let autoProxyRestartInFlight = null;

// Several pages (the frame, a phone) can ask at once. They share one run, so
// exactly one of them waits and re-checks and all of them get its result.
function autoRestartBlinkProxyIfStale() {
  if (!autoProxyRestartInFlight) {
    autoProxyRestartInFlight = runAutoRestartIfStale().finally(() => {
      autoProxyRestartInFlight = null;
    });
  }
  return autoProxyRestartInFlight;
}

async function runAutoRestartIfStale() {
  const proxy = await blinkProxyStatus();
  if (!proxyNeedsAutoRestart(proxy)) {
    return { stale: false, restarted: false };
  }

  const now = Date.now();
  const cooldownRemainingMs = Math.max(0, AUTO_PROXY_RESTART_COOLDOWN_MS - (now - lastAutoProxyRestartAt));
  if (lastAutoProxyRestartAt && cooldownRemainingMs > 0) {
    return { stale: true, restarted: false, skipped: true, reason: 'cooldown', cooldownRemainingMs };
  }

  await new Promise(resolve => setTimeout(resolve, AUTO_PROXY_RESTART_RECHECK_MS));
  if (!proxyNeedsAutoRestart(await blinkProxyStatus())) {
    // Not stamped: a real fault soon after this must still be acted on.
    return { stale: false, restarted: false, recovered: true };
  }

  lastAutoProxyRestartAt = Date.now();
  const result = await restartBlinkProxyAndWait(30000);
  return { stale: true, restarted: true, ...result };
}

async function toggleCameraMotion(slug) {
  const camera = cameraConfig(slug);
  if (!camera) throw new Error(`Unknown camera: ${slug}`);
  const enabled = state(camera.motionSwitch, 'off') === 'on';
  await haFetch(`/api/services/switch/turn_${enabled ? 'off' : 'on'}`, {
    method: 'POST',
    body: JSON.stringify({ entity_id: camera.motionSwitch })
  });
  await pollStates(true).catch(() => {});
  return cameraSummary(camera);
}

async function fetchCameraSnapshot(slug) {
  const camera = cameraConfig(slug);
  if (!camera) throw new Error(`Unknown camera: ${slug}`);
  await pollStates();

  let picture = attr(camera.sourceEntity, 'entity_picture', '');
  if (!picture) {
    const statePayload = await haFetch(`/api/states/${encodeURIComponent(camera.sourceEntity)}`);
    picture = statePayload?.attributes?.entity_picture || '';
  }
  if (!picture) throw new Error(`Camera has no snapshot: ${slug}`);

  const response = await haRawFetch(picture, {
    headers: { accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' }
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    buffer,
    contentType: response.headers.get('content-type') || 'image/jpeg'
  };
}

async function clipsForCamera(slug) {
  if (!cameraConfig(slug)) throw new Error(`Unknown camera: ${slug}`);
  return haFetch(`/api/blink_liveview_proxy/clips?camera=${encodeURIComponent(slug)}&hours=24&limit=20`);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const limit = 32 * 1024;
    let body = '';
    let settled = false;

    // Destroying the request on an oversized body used to leave this promise
    // pending forever, because neither `end` nor `error` fires afterwards.
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };

    req.on('data', chunk => {
      if (settled) return;
      body += chunk;
      if (body.length > limit) {
        const error = new Error('Request body too large.');
        error.statusCode = 413;
        // Stop reading but leave the socket alive long enough for the handler
        // to write a real 413 instead of hanging the connection up.
        req.pause();
        finish(error);
      }
    });
    req.on('end', () => {
      try {
        finish(null, body ? JSON.parse(body) : {});
      } catch (error) {
        finish(error);
      }
    });
    req.on('error', error => finish(error));
    req.on('aborted', () => finish(new Error('Request aborted.')));
  });
}

function send(res, status, headers, body = '') {
  res.writeHead(status, headers);
  res.end(body);
}

function sendJson(res, status, body) {
  send(res, status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  }, JSON.stringify(body));
}

function updateSupport() {
  return {
    method: UPDATE_REQUEST_PATH && UPDATE_SERVICE ? 'systemd' : 'manual',
    available: Boolean(UPDATE_REQUEST_PATH && UPDATE_SERVICE),
    service: UPDATE_SERVICE || '',
    reason: UPDATE_REQUEST_PATH && UPDATE_SERVICE
      ? ''
      : 'This panel was not installed with the managed systemd updater.'
  };
}

// The dashboard can run from several places.  The process cannot safely
// inspect the host's init system from inside a container, so only call an
// install type "detected" when it has an explicit, local signal.  A managed
// systemd deployment always wins: its installer supplies both of these
// variables, even when the service has a custom Frameo-era name.
function installInfo() {
  const managedSystemd = Boolean(UPDATE_REQUEST_PATH && UPDATE_SERVICE);
  if (managedSystemd) {
    return {
      method: 'systemd',
      label: 'Managed systemd service',
      detected: true,
      detail: `Update service: ${UPDATE_SERVICE}`
    };
  }
  // Home Assistant add-ons receive one of these Supervisor credentials. Do
  // not return either value; their presence is all the Overview needs.
  if (process.env.HASSIO_TOKEN || process.env.SUPERVISOR_TOKEN) {
    return {
      method: 'supervisor',
      label: 'Home Assistant add-on',
      detected: true,
      detail: 'Managed by the Home Assistant Supervisor'
    };
  }
  if (fs.existsSync('/.dockerenv')) {
    return {
      method: 'container',
      label: 'Docker container',
      detected: true,
      detail: 'Managed by the container host'
    };
  }
  return {
    method: 'manual',
    label: 'Manual or custom service',
    detected: false,
    detail: 'No managed installer was detected by the panel process'
  };
}

function localRequest(req) {
  const address = String(req.socket?.remoteAddress || '');
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function requestManagedUpdate(req) {
  if (!localRequest(req)) {
    const error = new Error('Managed updates may only be requested by the local Home Assistant host.');
    error.statusCode = 403;
    throw error;
  }
  const support = updateSupport();
  if (!support.available) {
    const error = new Error(support.reason);
    error.statusCode = 501;
    throw error;
  }
  fs.mkdirSync(path.dirname(UPDATE_REQUEST_PATH), { recursive: true });
  fs.writeFileSync(UPDATE_REQUEST_PATH, JSON.stringify({ requestedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
  return support;
}

// When the panel is reached through a reverse proxy that mounts it under a
// path prefix -- the bundled `ha_light_panel` Home Assistant integration does
// this so Nabu Casa can tunnel the panel -- the proxy forwards an
// `X-Ingress-Path` header naming the prefix the browser sees (e.g.
// `/api/ha_light_panel`). This script makes every client-side `fetch`/XHR
// absolute under that prefix, so one relative dashboard link works both on the
// LAN and remotely. Paths under `/api/blink_liveview_proxy/` are left at the
// origin root, because Home Assistant core serves those views itself. Reached
// directly on the LAN there is no header, the base is empty, and behaviour is
// unchanged.
function ingressHeadScript(ib) {
  return `<script>
(function () {
  window.IB = ${JSON.stringify(ib || '')};
  var IB = window.IB;
  if (!IB) return;
  function abs(u) {
    if (typeof u !== 'string' || !u) return u;
    if (u.charAt(0) !== '/' || u.charAt(1) === '/') return u;
    if (u.indexOf('/api/blink_liveview_proxy/') === 0) return u;
    if (u === IB || u.indexOf(IB + '/') === 0) return u;
    return IB + u;
  }
  var nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      return typeof input === 'string'
        ? nativeFetch.call(this, abs(input), init)
        : nativeFetch.call(this, input, init);
    };
  }
  var nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (typeof url === 'string') arguments[1] = abs(url);
    return nativeOpen.apply(this, arguments);
  };
})();
</script>`;
}

// The bottom-left nav row. With the settings page configured this splits into
// Cameras + Settings; without it, Cameras keeps the full width it had before
// the settings page existed.
function navButtonsMarkup() {
  const cameraIcon = `        <g transform="translate(${'${iconX}'} 17)">
          <rect width="44" height="36" fill="transparent"/>
          <g transform="translate(7 5)">
          <rect x="0" y="4" width="30" height="22" rx="5" fill="none" stroke="#fff" stroke-width="3"/>
          <path d="M9 4 L13 0 H22 L26 4" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>
          <circle cx="15" cy="15" r="5" fill="none" stroke="#fff" stroke-width="3"/>
          </g>
        </g>`;

  if (!settingsPageEnabled()) {
    return `      <g class="button" id="camerasButton" transform="translate(28 532)">
        <rect width="376" height="70" rx="8" fill="#0f766e"/>
${cameraIcon.replace('${iconX}', '112')}
        <rect x="166" y="16" width="108" height="42" fill="transparent"/>
        <text x="220" y="43" text-anchor="middle" fill="#fff" font-size="25" font-weight="850">Cameras</text>
      </g>`;
  }

  return `      <g class="button" id="camerasButton" transform="translate(28 532)">
        <rect width="180" height="70" rx="8" fill="#0f766e"/>
${cameraIcon.replace('${iconX}', '18')}
        <rect x="62" y="16" width="106" height="42" fill="transparent"/>
        <text x="112" y="43" text-anchor="middle" fill="#fff" font-size="20" font-weight="850">Cameras</text>
      </g>

      <g class="button" id="settingsButton" transform="translate(224 532)">
        <rect width="180" height="70" rx="8" fill="#334155"/>
        <g transform="translate(18 17)">
          <rect width="36" height="36" fill="transparent"/>
          <circle cx="18" cy="18" r="7" fill="none" stroke="#fff" stroke-width="3"/>
          <path fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"
            d="M18 4 L18 8 M18 28 L18 32 M4 18 L8 18 M28 18 L32 18
               M7.8 7.8 L10.6 10.6 M25.4 25.4 L28.2 28.2 M7.8 28.2 L10.6 25.4 M25.4 10.6 L28.2 7.8"/>
        </g>
        <rect x="62" y="16" width="106" height="42" fill="transparent"/>
        <text x="112" y="43" text-anchor="middle" fill="#fff" font-size="20" font-weight="850">Settings</text>
      </g>`;
}

function clientHtml(ib = '') {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <title>${escapeHtml(PANEL.title || 'Frameo Climate')}</title>
  ${ingressHeadScript(ib)}
  <style>
    html,
    body {
      width: 100%;
      height: 100%;
      margin: 0;
      overflow: hidden;
      background: #071017;
      color: #f8fafc;
      font-family: Inter, Roboto, Arial, sans-serif;
      user-select: none;
      touch-action: none;
    }

    svg {
      display: block;
      width: 100vw;
      height: 100vh;
      background: #071017;
    }

    text {
      dominant-baseline: auto;
      letter-spacing: 0;
      pointer-events: none;
    }

    .card {
      fill: #0f1d29;
      stroke: rgba(255,255,255,0.08);
      stroke-width: 1;
    }

    .button {
      cursor: pointer;
      touch-action: manipulation;
    }

    .button rect,
    .button path {
      transition: opacity 0.05s linear;
    }

    .button:active rect,
    .button:active path {
      opacity: 0.78;
    }

    .label {
      fill: rgba(248,250,252,0.7);
      font-size: 18px;
      font-weight: 650;
    }

    .value {
      fill: #fff;
      font-size: 34px;
      font-weight: 850;
    }

    .small {
      fill: rgba(248,250,252,0.75);
      font-size: 15px;
      font-weight: 650;
    }

    .tiny {
      fill: rgba(248,250,252,0.68);
      font-size: 13px;
      font-weight: 650;
    }

    .metric-icon {
      fill: none;
      stroke: rgba(248,250,252,0.72);
      stroke-width: 2.4;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .map-line {
      stroke: rgba(255,255,255,0.22);
      stroke-width: 3;
      fill: none;
    }

    .room {
      stroke: rgba(255,255,255,0.18);
      stroke-width: 2;
    }

    .heat-spot {
      mix-blend-mode: screen;
      pointer-events: none;
    }

    .pill {
      fill: rgba(5,8,12,0.68);
      stroke: rgba(255,255,255,0.28);
      stroke-width: 1;
    }

    .pending .pending-dim {
      opacity: 0.68;
    }

    .action-spinner {
      display: none;
      pointer-events: none;
    }

    .pending .action-spinner {
      display: block;
    }

    .modal-backdrop {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(2,6,10,0.58);
      z-index: 100;
    }

    .modal-backdrop.hidden {
      display: none;
    }

    .modal {
      width: min(480px, calc(100vw - 48px));
      border-radius: 8px;
      padding: 24px;
      background: #0f1d29;
      border: 1px solid rgba(255,255,255,0.14);
      box-shadow: 0 24px 72px rgba(0,0,0,0.45);
    }

    .modal-title {
      margin: 0 0 10px;
      font-size: 24px;
      font-weight: 850;
    }

    .modal-body {
      margin: 0 0 20px;
      color: rgba(248,250,252,0.76);
      font-size: 17px;
      line-height: 1.38;
    }

    .modal-button {
      border: 0;
      border-radius: 8px;
      padding: 13px 20px;
      background: #38bdf8;
      color: #03111c;
      font: inherit;
      font-size: 17px;
      font-weight: 850;
    }
    .modal-actions { display: flex; justify-content: flex-end; gap: 9px; }
    .secondary-modal { background: #334155; color: #f8fafc; }
    @keyframes alarmPulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.55; }
    }
    .alarm-pulse { animation: alarmPulse 1.1s ease-in-out infinite; }

    /* Portrait phones (e.g. the dashboard embedded in the HA app): let the
       panel fill the width and scroll vertically. applyLayout() switches the
       SVG to a tall viewBox and stacks the panels. Landscape (the frame,
       tablets, desktop) is unaffected. */
    @media (max-aspect-ratio: 1 / 1) {
      html,
      body {
        height: auto;
        min-height: 100%;
        overflow-x: hidden;
        overflow-y: auto;
        touch-action: pan-y;
      }
      svg#dash {
        width: 100vw;
        height: auto;
      }
    }

  </style>
</head>
<body>
  <svg id="dash" viewBox="0 0 1280 800" role="img" aria-label="Frameo climate dashboard">
    <defs>
      <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stop-color="#0b1f28"/>
        <stop offset="0.55" stop-color="#08151f"/>
        <stop offset="1" stop-color="#05080c"/>
      </linearGradient>
      <linearGradient id="modeGrad" x1="0" x2="1" y1="0" y2="1">
        <stop id="modeGradA" offset="0" stop-color="#22c55e"/>
        <stop id="modeGradB" offset="1" stop-color="#047857"/>
      </linearGradient>
      <linearGradient id="coolGrad" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stop-color="#38bdf8"/>
        <stop offset="1" stop-color="#1d4ed8"/>
      </linearGradient>
      <linearGradient id="heatGrad" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stop-color="#fb923c"/>
        <stop offset="1" stop-color="#b91c1c"/>
      </linearGradient>
      <linearGradient id="resetGrad" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stop-color="#14b8a6"/>
        <stop offset="1" stop-color="#0f766e"/>
      </linearGradient>
    </defs>

    <rect width="1280" height="800" fill="url(#bg)"/>

    <g id="topCards">
      <g id="topCard0" class="button" data-action="blinkToggle" transform="translate(24 20)">
        <rect id="blinkCard" class="pending-dim" width="230" height="112" rx="8" fill="#334155"/>
        <text id="hdrBlink" x="18" y="38" class="label">Blink system</text>
        <text id="blinkState" x="18" y="78" class="value">--</text>
        <text id="blinkHint" x="18" y="99" class="tiny">Tap to arm</text>
        <g class="action-spinner" data-spinner="blinkToggle" transform="translate(204 34)">
          <circle r="12" fill="none" stroke="rgba(255,255,255,0.86)" stroke-width="4" stroke-linecap="round" stroke-dasharray="20 56">
            <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="0.8s" repeatCount="indefinite"/>
          </circle>
        </g>
      </g>
      <g id="topCard1" transform="translate(270 20)">
        <rect id="modeCard" width="230" height="112" rx="8" fill="url(#modeGrad)"/>
        <text id="hdrMode" x="18" y="38" class="label">${escapeHtml(LABELS.mode || 'Current mode')}</text>
        <text id="modeLabel" x="18" y="78" class="value">--</text>
        <g id="modeTimerGroup" transform="translate(18 91)" style="display:none">
          <rect width="146" height="6" rx="3" fill="rgba(255,255,255,0.24)"/>
          <rect id="modeTimerBar" width="0" height="6" rx="3" fill="rgba(255,255,255,0.88)"/>
          <text id="modeTimerText" x="158" y="8" class="tiny">--</text>
        </g>
      </g>
      <g id="topCard2" transform="translate(516 20)">
        <rect class="card" width="230" height="112" rx="8"/>
        <text id="hdrComfort" x="18" y="38" class="label">${escapeHtml(LABELS.comfortBand || 'Comfort band')}</text>
        <text id="band" x="18" y="78" class="value">--</text>
      </g>
      <g id="topCard3" transform="translate(762 20)">
        <rect class="card" width="230" height="112" rx="8"/>
        <text id="hdrOutside" x="18" y="38" class="label">${escapeHtml(LABELS.outside || 'Outside')}</text>
        <text id="outside" x="18" y="78" class="value">--</text>
      </g>
      <g id="topCard4" transform="translate(1008 20)">
        <rect id="systemCard" class="card" width="248" height="112" rx="8"/>
        <text id="hdrHaBox" x="18" y="38" class="label">HA box</text>
        <text id="systemTemps" x="18" y="72" fill="#fff" font-size="28" font-weight="900">--</text>
        <text id="systemLoad" x="18" y="99" class="tiny">--</text>
      </g>
    </g>

    <g id="roomsPanel" transform="translate(24 156)">
      <rect id="roomsBg" width="776" height="620" rx="8" fill="#071017" stroke="rgba(255,255,255,0.08)"/>
      <text id="roomsTitle" x="24" y="42"><tspan id="roomsTitleLabel" class="label">${escapeHtml(LABELS.rooms || 'Rooms & thermostats')}</tspan><tspan id="roomsSubtitle" fill="rgba(248,250,252,0.4)" font-size="14" font-weight="600"> • Live comfort readings</tspan></text>

      <g id="roomCard0" transform="translate(24 94)">
        <rect id="roomFill0" width="226" height="208" rx="8" fill="#102131" stroke="rgba(255,255,255,0.08)"/>
        <circle id="roomDot0" cx="190" cy="34" r="12" fill="#22c55e"/>
        <text id="roomName0" x="18" y="42" class="label">--</text>
        <text id="roomTemp0" x="18" y="105" fill="#fff" font-size="52" font-weight="900">--</text>
        <g id="roomHumGroup0" transform="translate(20 128)">
          <path id="roomHumIcon0" class="metric-icon" d="M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z"/>
          <text id="roomHum0" x="26" y="18" class="small">--</text>
        </g>
        <g id="roomBatteryGroup0" transform="translate(120 130)">
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="roomBattery0" x="36" y="17" class="small">--</text>
        </g>
        <text id="roomExtra0" x="20" y="178" class="tiny">--</text>
      </g>

      <g id="roomCard1" transform="translate(275 94)">
        <rect id="roomFill1" width="226" height="208" rx="8" fill="#102131" stroke="rgba(255,255,255,0.08)"/>
        <circle id="roomDot1" cx="190" cy="34" r="12" fill="#22c55e"/>
        <text id="roomName1" x="18" y="42" class="label">--</text>
        <text id="roomTemp1" x="18" y="105" fill="#fff" font-size="52" font-weight="900">--</text>
        <g id="roomHumGroup1" transform="translate(20 128)">
          <path id="roomHumIcon1" class="metric-icon" d="M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z"/>
          <text id="roomHum1" x="26" y="18" class="small">--</text>
        </g>
        <g id="roomBatteryGroup1" transform="translate(120 130)">
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="roomBattery1" x="36" y="17" class="small">--</text>
        </g>
        <text id="roomExtra1" x="20" y="178" class="tiny">--</text>
      </g>

      <g id="roomCard2" transform="translate(526 94)">
        <rect id="roomFill2" width="226" height="208" rx="8" fill="#102131" stroke="rgba(255,255,255,0.08)"/>
        <circle id="roomDot2" cx="190" cy="34" r="12" fill="#22c55e"/>
        <text id="roomName2" x="18" y="42" class="label">--</text>
        <text id="roomTemp2" x="18" y="105" fill="#fff" font-size="52" font-weight="900">--</text>
        <g id="roomHumGroup2" transform="translate(20 128)">
          <path id="roomHumIcon2" class="metric-icon" d="M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z"/>
          <text id="roomHum2" x="26" y="18" class="small">--</text>
        </g>
        <g id="roomBatteryGroup2" transform="translate(120 130)">
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="roomBattery2" x="36" y="17" class="small">--</text>
        </g>
        <text id="roomExtra2" x="20" y="178" class="tiny">--</text>
      </g>

      <g id="roomCard3" transform="translate(24 313)">
        <rect id="roomFill3" width="226" height="208" rx="8" fill="#102131" stroke="rgba(255,255,255,0.08)"/>
        <circle id="roomDot3" cx="190" cy="34" r="12" fill="#22c55e"/>
        <text id="roomName3" x="18" y="42" class="label">--</text>
        <text id="roomTemp3" x="18" y="105" fill="#fff" font-size="52" font-weight="900">--</text>
        <g id="roomHumGroup3" transform="translate(20 128)">
          <path id="roomHumIcon3" class="metric-icon" d="M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z"/>
          <text id="roomHum3" x="26" y="18" class="small">--</text>
        </g>
        <g id="roomBatteryGroup3" transform="translate(120 130)">
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="roomBattery3" x="36" y="17" class="small">--</text>
        </g>
        <text id="roomExtra3" x="20" y="178" class="tiny">--</text>
      </g>

      <g id="roomCard4" transform="translate(275 313)">
        <rect id="roomFill4" width="226" height="208" rx="8" fill="#102131" stroke="rgba(255,255,255,0.08)"/>
        <circle id="roomDot4" cx="190" cy="34" r="12" fill="#22c55e"/>
        <text id="roomName4" x="18" y="42" class="label">--</text>
        <text id="roomTemp4" x="18" y="105" fill="#fff" font-size="52" font-weight="900">--</text>
        <g id="roomHumGroup4" transform="translate(20 128)">
          <path id="roomHumIcon4" class="metric-icon" d="M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z"/>
          <text id="roomHum4" x="26" y="18" class="small">--</text>
        </g>
        <g id="roomBatteryGroup4" transform="translate(120 130)">
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="roomBattery4" x="36" y="17" class="small">--</text>
        </g>
        <text id="roomExtra4" x="20" y="178" class="tiny">--</text>
        <g id="roomMiniFanGroup4" transform="translate(20 160)">
          <circle class="metric-icon" cx="11" cy="11" r="2.2"/>
          <path class="metric-icon" d="M11 8 C8 3 13 1 16 5 C14 6 12.5 7 11 8"/>
          <path class="metric-icon" d="M13 12 C19 11 19 17 14 18 C14 15 13.7 13.5 13 12"/>
          <path class="metric-icon" d="M9 12 C6 17 1 14 3 9 C5 11 7 11.7 9 12"/>
          <text id="roomMiniFan4" x="30" y="17" class="tiny">--</text>
        </g>
        <g id="roomMiniCompressorGroup4" transform="translate(118 160)">
          <rect class="metric-icon" x="0" y="5" width="24" height="14" rx="3"/>
          <path class="metric-icon" d="M5 10 H19"/>
          <path class="metric-icon" d="M5 14 H15"/>
          <text id="roomMiniCompressor4" x="32" y="17" class="tiny">--</text>
        </g>
      </g>

      <g id="roomCard5" transform="translate(526 313)">
        <rect id="roomFill5" width="226" height="208" rx="8" fill="#102131" stroke="rgba(255,255,255,0.08)"/>
        <circle id="roomDot5" cx="190" cy="34" r="12" fill="#22c55e"/>
        <text id="roomName5" x="18" y="42" class="label">--</text>
        <text id="roomTemp5" x="18" y="105" fill="#fff" font-size="52" font-weight="900">--</text>
        <g id="roomHumGroup5" transform="translate(20 128)">
          <path id="roomHumIcon5" class="metric-icon" d="M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z"/>
          <text id="roomHum5" x="26" y="18" class="small">--</text>
        </g>
        <g id="roomBatteryGroup5" transform="translate(120 130)">
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="roomBattery5" x="36" y="17" class="small">--</text>
        </g>
        <text id="roomExtra5" x="20" y="178" class="tiny">--</text>
      </g>

      <g id="btnBalance" transform="translate(24 532)">
        <g id="balancePrimary" class="button" data-action="assist" role="button" tabindex="0" aria-label="Balance Rooms">
          <rect id="balanceBg" class="pending-dim" width="226" height="70" rx="8" fill="#4f46e5"/>
          <g id="balanceIcon" transform="translate(20 27)">
            <path d="M2 23 C13 23 15 7 27 7" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
            <path d="M2 10 C11 10 14 15 22 15" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
            <path d="M23 3 L30 7 L23 12" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M17 11 L24 15 L17 20" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
          </g>
          <text id="btnBalanceText" x="130" y="47" text-anchor="middle" fill="#fff" font-size="18" font-weight="850">Balance Rooms</text>
          <text id="btnBalanceText2" x="54.5" y="49" text-anchor="middle" fill="#fff" font-size="18" font-weight="850" style="display:none"></text>
          <g id="balanceSpinner" class="action-spinner" data-spinner="assist" transform="translate(216 40)">
            <circle r="9" fill="none" stroke="rgba(255,255,255,0.86)" stroke-width="3" stroke-linecap="round" stroke-dasharray="15 42">
              <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="0.8s" repeatCount="indefinite"/>
            </circle>
          </g>
        </g>

        <g id="btnBalanceCompanion" class="button" data-action="balanceCompanion" role="button" tabindex="0" style="display:none">
          <title id="companionTitle"></title>
          <rect id="companionBg" class="pending-dim" width="109" height="70" rx="8" fill="#d97706"/>
          <text id="companionText" x="54.5" y="28" text-anchor="middle" fill="#fff" font-size="18" font-weight="850"></text>
          <text id="companionText2" x="54.5" y="49" text-anchor="middle" fill="#fff" font-size="18" font-weight="850"></text>
          <g id="companionSpinner" class="action-spinner" transform="translate(97 58)">
            <circle r="6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-dasharray="10 28">
              <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="0.8s" repeatCount="indefinite"/>
            </circle>
          </g>
        </g>
      </g>

      <g id="btnAlarms" class="button" data-action="showAlarms" transform="translate(275 532)">
        <rect id="alarmCardFill" width="226" height="70" rx="8" fill="#0f1d29" stroke="rgba(255,255,255,0.12)"/>
        <g id="alarmInner">
        <circle id="alarmSmoke0" cx="23" cy="20" r="10" fill="rgba(255,255,255,0.18)"/>
        <text x="23" y="23" text-anchor="middle" font-size="5" font-weight="800" fill="rgba(255,255,255,0.65)">CO</text>
        <text x="23" y="41" text-anchor="middle" fill="rgba(248,250,252,0.55)" font-size="8.5" font-weight="700">Kit</text>
        <text id="alarmStatus0" x="23" y="55" text-anchor="middle" fill="rgba(255,255,255,0.35)" font-size="7.5">--</text>
        <circle id="alarmSmoke1" cx="68" cy="20" r="10" fill="rgba(255,255,255,0.18)"/>
        <circle cx="68" cy="20" r="3" fill="rgba(0,0,0,0.2)"/>
        <text x="68" y="41" text-anchor="middle" fill="rgba(248,250,252,0.55)" font-size="8.5" font-weight="700">Off</text>
        <text id="alarmStatus1" x="68" y="55" text-anchor="middle" fill="rgba(255,255,255,0.35)" font-size="7.5">--</text>
        <circle id="alarmSmoke2" cx="113" cy="20" r="10" fill="rgba(255,255,255,0.18)"/>
        <circle cx="113" cy="20" r="3" fill="rgba(0,0,0,0.2)"/>
        <text x="113" y="41" text-anchor="middle" fill="rgba(248,250,252,0.55)" font-size="8.5" font-weight="700">Mas</text>
        <text id="alarmStatus2" x="113" y="55" text-anchor="middle" fill="rgba(255,255,255,0.35)" font-size="7.5">--</text>
        <circle id="alarmSmoke3" cx="158" cy="20" r="10" fill="rgba(255,255,255,0.18)"/>
        <circle cx="158" cy="20" r="3" fill="rgba(0,0,0,0.2)"/>
        <text x="158" y="41" text-anchor="middle" fill="rgba(248,250,252,0.55)" font-size="8.5" font-weight="700">Ren</text>
        <text id="alarmStatus3" x="158" y="55" text-anchor="middle" fill="rgba(255,255,255,0.35)" font-size="7.5">--</text>
        <circle id="alarmSmoke4" cx="203" cy="20" r="10" fill="rgba(255,255,255,0.18)"/>
        <circle cx="203" cy="20" r="3" fill="rgba(0,0,0,0.2)"/>
        <text x="203" y="41" text-anchor="middle" fill="rgba(248,250,252,0.55)" font-size="8.5" font-weight="700">Liv</text>
        <text id="alarmStatus4" x="203" y="55" text-anchor="middle" fill="rgba(255,255,255,0.35)" font-size="7.5">--</text>
        </g>
      </g>

      <g id="btnSilence" class="button" data-action="silenceAlarm" transform="translate(526 532)">
        <rect id="silenceBtnFill" class="pending-dim" width="226" height="70" rx="8" fill="#166534"/>
        <text id="silenceBtnText" x="90" y="47" text-anchor="middle" fill="#fff" font-size="15" font-weight="850">No Smoke Detected</text>
        <g id="silenceCheckIcon" transform="translate(200 40)">
          <circle r="13" fill="rgba(255,255,255,0.15)"/>
          <path d="M-5 0 L-1 5 L7 -5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g id="silenceFireIcon" transform="translate(200 40)" style="display:none">
          <path d="M0 11 C-6 11 -10 6 -10 1 C-10 -4 -5 -8 0 -13 C0 -8 2 -5 3 -4 C4 -7 3 -10 4 -13 C4 -8 9 -4 9 1 C9 6 5 11 0 11Z" fill="#f97316"/>
          <path d="M0 7 C-3 7 -5 4 -5 1 C-5 -1 -3 -4 0 -7 C0 -4 2 -2 2 0 C3 -2 2 -4 2 -7 C5 -4 5 1 5 1 C5 4 3 7 0 7Z" fill="#fbbf24"/>
        </g>
        <g class="action-spinner" data-spinner="silenceAlarm" transform="translate(213 40)">
          <circle r="9" fill="none" stroke="rgba(255,255,255,0.86)" stroke-width="3" stroke-linecap="round" stroke-dasharray="15 42">
            <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="0.8s" repeatCount="indefinite"/>
          </circle>
        </g>
      </g>
    </g>

    <g id="controls" transform="translate(824 156)">
      <rect width="432" height="620" rx="8" fill="#0f1d29" stroke="rgba(255,255,255,0.08)"/>
      <text id="hdrFamily" x="28" y="42" class="label">${escapeHtml(LABELS.target || 'Family target')}</text>
      <text id="targetMain" x="28" y="108" fill="#fff" font-size="64" font-weight="900">--</text>
      <text id="targetDetail" x="30" y="138" class="small">--</text>

      <g class="button" data-action="cooler" transform="translate(28 160)">
        <rect width="176" height="88" rx="8" fill="url(#coolGrad)"/>
        <text x="88" y="50" text-anchor="middle" fill="#fff" font-size="46" font-weight="900">-</text>
        <text x="88" y="74" text-anchor="middle" class="tiny">Cooler</text>
      </g>

      <g class="button" data-action="warmer" transform="translate(228 160)">
        <rect width="176" height="88" rx="8" fill="url(#heatGrad)"/>
        <text x="88" y="50" text-anchor="middle" fill="#fff" font-size="46" font-weight="900">+</text>
        <text x="88" y="74" text-anchor="middle" class="tiny">Warmer</text>
      </g>

      <g class="button" data-toggle="moveBand" transform="translate(30 260)">
        <rect id="moveBandBox" width="28" height="28" rx="6" fill="#071017" stroke="rgba(255,255,255,0.36)" stroke-width="2"/>
        <path id="moveBandCheck" d="M7 15 L12 20 L22 8" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" style="display:none"/>
        <text x="42" y="21" class="small">Move comfort band</text>
      </g>

      <g class="button" data-action="reset" transform="translate(28 302)">
        <rect width="376" height="64" rx="8" fill="url(#resetGrad)"/>
        <text x="188" y="42" text-anchor="middle" fill="#fff" font-size="27" font-weight="850">Reset Target</text>
      </g>

      <g id="sockPanel" transform="translate(28 376)">
        <rect id="sockFill" width="376" height="142" rx="8" fill="#0a1620" stroke="rgba(255,255,255,0.08)"/>
        <text id="hdrSock" x="18" y="32" class="small">${escapeHtml((PANEL.statusPanel || {}).label || 'Status')}</text>
        <text id="sockStatus" x="18" y="62" fill="#fff" font-size="28" font-weight="850">--</text>
        <g id="sockHeartMetric" transform="translate(24 96)">
          <rect width="126" height="32" fill="transparent"/>
          <path class="metric-icon" d="M11 21 C5 16 2 13 2 8.8 C2 5.8 4.2 3.8 7 3.8 C8.8 3.8 10.2 4.7 11 6 C11.8 4.7 13.2 3.8 15 3.8 C17.8 3.8 20 5.8 20 8.8 C20 13 17 16 11 21 Z"/>
          <text id="sockHeart" x="42" y="20" fill="#fff" font-size="22" font-weight="850">--</text>
        </g>
        <g id="sockOxygenMetric" transform="translate(172 96)">
          <rect width="82" height="32" fill="transparent"/>
          <circle class="metric-icon" cx="11" cy="12" r="9"/>
          <text x="11" y="16" text-anchor="middle" fill="rgba(248,250,252,0.72)" font-size="9" font-weight="900">O2</text>
          <text id="sockOxygen" x="38" y="20" fill="#fff" font-size="22" font-weight="850">--</text>
        </g>
        <g id="sockBatteryMetric" transform="translate(278 99)">
          <rect width="76" height="29" fill="transparent"/>
          <rect class="metric-icon" x="0" y="4" width="22" height="13" rx="3"/>
          <path class="metric-icon" d="M25 8 L25 13"/>
          <text id="sockBattery" x="38" y="17" fill="#fff" font-size="22" font-weight="850">--</text>
        </g>
        <text id="sockSignal" x="300" y="32" text-anchor="start" class="tiny">--</text>
      </g>

${navButtonsMarkup()}
    </g>

${layoutCardMarkup()}
    <text id="connection" x="1254" y="792" text-anchor="end" class="tiny">connecting</text>
  </svg>

  <div id="infoModal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="infoModalTitle">
    <div class="modal">
      <h2 id="infoModalTitle" class="modal-title">Balance Rooms</h2>
      <div id="infoModalBody" class="modal-body">Balance Rooms runs during active heating or cooling; dry assist waits for the next heat/cool run.</div>
      <div class="modal-actions"><button id="infoModalClose" class="modal-button secondary-modal" type="button">Got it</button><button id="infoModalConfirm" class="modal-button" type="button" hidden>Continue</button></div>
    </div>
  </div>

  <script>
    const els = {
      modeLabel: document.getElementById('modeLabel'),
      modeGradA: document.getElementById('modeGradA'),
      modeGradB: document.getElementById('modeGradB'),
      modeTimerGroup: document.getElementById('modeTimerGroup'),
      modeTimerBar: document.getElementById('modeTimerBar'),
      modeTimerText: document.getElementById('modeTimerText'),
      blinkCard: document.getElementById('blinkCard'),
      blinkState: document.getElementById('blinkState'),
      blinkHint: document.getElementById('blinkHint'),
      band: document.getElementById('band'),
      outside: document.getElementById('outside'),
      systemCard: document.getElementById('systemCard'),
      systemTemps: document.getElementById('systemTemps'),
      systemLoad: document.getElementById('systemLoad'),
      moveBandBox: document.getElementById('moveBandBox'),
      moveBandCheck: document.getElementById('moveBandCheck'),
      targetMain: document.getElementById('targetMain'),
      targetDetail: document.getElementById('targetDetail'),
      roomsSubtitle: document.getElementById('roomsSubtitle'),
      sockFill: document.getElementById('sockFill'),
      sockStatus: document.getElementById('sockStatus'),
      sockHeart: document.getElementById('sockHeart'),
      sockOxygen: document.getElementById('sockOxygen'),
      sockBattery: document.getElementById('sockBattery'),
      sockSignal: document.getElementById('sockSignal'),
      camerasButton: document.getElementById('camerasButton'),
      connection: document.getElementById('connection'),
      infoModal: document.getElementById('infoModal'),
      infoModalTitle: document.getElementById('infoModalTitle'),
      infoModalBody: document.getElementById('infoModalBody'),
      infoModalClose: document.getElementById('infoModalClose'),
      infoModalConfirm: document.getElementById('infoModalConfirm'),
      alarmCardFill: document.getElementById('alarmCardFill'),
      silenceBtnFill: document.getElementById('silenceBtnFill'),
      silenceBtnText: document.getElementById('silenceBtnText'),
      silenceCheckIcon: document.getElementById('silenceCheckIcon'),
      silenceFireIcon: document.getElementById('silenceFireIcon')
    };

    const alarmDots = {
      smoke: Array.from({ length: 5 }, (_, i) => document.getElementById('alarmSmoke' + i))
    };
    const alarmStatusEls = Array.from({ length: 5 }, (_, i) => document.getElementById('alarmStatus' + i));

    const appState = {
      latest: null,
      moveBand: localStorage.getItem('frameoMoveBand') !== 'false'
    };

    const roomNodes = Array.from({ length: 6 }, (_, index) => ({
      group: document.getElementById('roomCard' + index),
      fill: document.getElementById('roomFill' + index),
      dot: document.getElementById('roomDot' + index),
      name: document.getElementById('roomName' + index),
      temp: document.getElementById('roomTemp' + index),
      humGroup: document.getElementById('roomHumGroup' + index),
      humIcon: document.getElementById('roomHumIcon' + index),
      hum: document.getElementById('roomHum' + index),
      batteryGroup: document.getElementById('roomBatteryGroup' + index),
      battery: document.getElementById('roomBattery' + index),
      miniFanGroup: document.getElementById('roomMiniFanGroup' + index),
      miniFan: document.getElementById('roomMiniFan' + index),
      miniCompressorGroup: document.getElementById('roomMiniCompressorGroup' + index),
      miniCompressor: document.getElementById('roomMiniCompressor' + index),
      extra: document.getElementById('roomExtra' + index)
    }));
    const roomLayout = ${jsValue((PANEL.layout || {}).roomCards || {})};
    const layoutCardsConfig = ${jsValue(configuredLayoutCards())};
    const layoutActionCards = layoutCardsConfig.filter(card => card.type === 'action' && card.action);
    const nativeLayoutConfig = ${jsValue(configuredNativeLayoutCards())};
    const balanceActionConfig = ${jsValue(balanceActionConfig())};
    const companionConfig = ${jsValue(companionClientConfig())};
    const pendingActions = new Set();
    const layoutResponsive = ${jsValue((PANEL.layout || {}).canvas?.responsive || 'auto')};

    // The editor stores native room-card styling by room id. It intentionally
    // leaves the dynamic heat/cool dot alone, while geometry, font sizes, and
    // the base card colour become part of the live SVG dashboard.
    function applyConfiguredRoomLayout() {
      if (portraitMedia && portraitMedia.matches) return;
      (dataRooms || []).forEach((room, index) => {
        const style = roomLayout[room.id];
        const node = roomNodes[index];
        if (!style || !node) return;
        const x = Number(style.x), y = Number(style.y), w = Number(style.w), h = Number(style.h);
        if (Number.isFinite(x) && Number.isFinite(y) && node.group) node.group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        if (Number.isFinite(w) && w >= 70 && node.fill) {
          node.fill.setAttribute('width', String(w));
          if (node.dot) node.dot.setAttribute('cx', String(Math.max(24, w - 36)));
        }
        if (Number.isFinite(h) && h >= 48 && node.fill) node.fill.setAttribute('height', String(h));
        if (node.fill && /^#[0-9a-f]{6}$/i.test(String(style.background || ''))) node.fill.dataset.panelBackground = style.background;
        if (node.name && Number.isFinite(Number(style.titleSize))) node.name.setAttribute('font-size', String(style.titleSize));
        if (node.temp && Number.isFinite(Number(style.valueSize))) node.temp.setAttribute('font-size', String(style.valueSize));
      });
    }

    // Native regions retain their internal SVG and behavior; the builder only
    // changes the region's outer box. Scaling the group carries its live text,
    // controls, and child cards with it instead of replacing them with a mock.
    function applyConfiguredNativeLayout() {
      if (portraitMedia && portraitMedia.matches) return;
      const titleTargets = {
        topCard0: 'hdrBlink', topCard1: 'hdrMode', topCard2: 'hdrComfort',
        topCard3: 'hdrOutside', topCard4: 'hdrHaBox', roomsPanel: 'roomsTitleLabel',
        controls: 'hdrFamily'
      };
      nativeLayoutConfig.forEach(card => {
        const node = byId(card.id);
        if (!node) return;
        const scaleX = card.w / card.baseW;
        const scaleY = card.h / card.baseH;
        if (![card.x, card.y, scaleX, scaleY].every(Number.isFinite)) return;
        node.setAttribute('transform', 'translate(' + card.x + ' ' + card.y + ') scale(' + scaleX + ' ' + scaleY + ')');
        const title = byId(titleTargets[card.id]);
        if (title && card.title) title.textContent = card.title;
      });
    }
    const dataRooms = ${jsValue((PANEL.rooms || []).map(room => ({ id: room.id || '' })))};

    const modeColors = {
      heat: ['#fb923c', '#b91c1c'],
      cool: ['#38bdf8', '#1d4ed8'],
      dry: ['#38bdf8', '#b45309'],
      balance: ['#a78bfa', '#4f46e5'],
      fan: ['#2dd4bf', '#0f766e'],
      maintenance: ['#facc15', '#a16207'],
      paused: ['#ef4444', '#581c87'],
      offline: ['#f59e0b', '#7c2d12'],
      hold: ['#22c55e', '#047857']
    };

    function setText(id, value) {
      if (!id) return;
      id.textContent = value;
    }

    function setFittedText(id, value, maxWidth, baseSize = 22, minSize = 18) {
      if (!id) return;
      id.textContent = value;
      id.style.fontSize = baseSize + 'px';
      id.removeAttribute('textLength');
      id.removeAttribute('lengthAdjust');
      if (!maxWidth || typeof id.getComputedTextLength !== 'function') return;
      try {
        let size = baseSize;
        while (size > minSize && id.getComputedTextLength() > maxWidth) {
          size -= 1;
          id.style.fontSize = size + 'px';
        }
      } catch (error) {}
    }

    function setModeText(value) {
      if (!els.modeLabel) return;
      setFittedText(els.modeLabel, value, 198, 31, 10);
    }

    function timerClock(seconds) {
      const value = Number(seconds);
      if (!Number.isFinite(value) || value <= 0) return '';
      const total = Math.max(0, Math.ceil(value));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const remainingSeconds = total % 60;
      if (hours > 0) return hours + ':' + String(minutes).padStart(2, '0');
      return minutes + ':' + String(remainingSeconds).padStart(2, '0');
    }

    function setModeTimer(timer) {
      const visible = Boolean(timer && timer.remaining);
      setVisible(els.modeTimerGroup, visible);
      if (!visible) return;
      const progress = Number.isFinite(timer.progress) ? Math.max(0, Math.min(1, timer.progress)) : 1;
      els.modeTimerBar.setAttribute('width', String(Math.max(6, Math.round(146 * progress))));
      setText(els.modeTimerText, timerClock(timer.remainingSeconds) || timer.remaining);
    }

    function temp(value, places = 0) {
      return Number.isFinite(value) ? value.toFixed(places) + ' F' : '--';
    }

    function pct(value) {
      return Number.isFinite(value) ? value.toFixed(value % 1 ? 1 : 0) + '%' : '--';
    }

    function setVisible(node, visible) {
      if (!node) return;
      node.style.display = visible ? '' : 'none';
    }

    function setPending(name, pending) {
      document.querySelectorAll('[data-action="' + name + '"]').forEach(node => {
        node.classList.toggle('pending', pending);
      });
    }

    // Both buttons stay inside the builder's Balance region, so moving or
    // scaling that region also moves/scales the companion. Portrait changes
    // its internal width; the builder keeps the original 226px coordinate box.
    function applyBalanceCompanion() {
      const companion = appState.latest?.balance?.companion || {};
      const visible = companion.visible === true;
      const width = portraitMedia.matches ? 432 : 226;
      const half = (width - 8) / 2;
      const primaryWidth = visible ? half : width;
      const primaryLabel = nativeLayoutConfig.find(card => card.id === 'btnBalance')?.title || 'Balance Rooms';
      const lines = label => {
        const words = String(label).trim().split(/\\s+/);
        const middle = Math.ceil(words.length / 2);
        return [words.slice(0, middle).join(' '), words.slice(middle).join(' ')];
      };
      setA(byId('balanceBg'), 'width', primaryWidth);
      setA(byId('btnBalanceText'), 'x', visible ? half / 2 : (portraitMedia.matches ? 216 : 130));
      setA(byId('btnBalanceText'), 'y', visible ? 28 : 47);
      setText(byId('btnBalanceText'), visible ? lines(primaryLabel)[0] : primaryLabel);
      setText(byId('btnBalanceText2'), lines(primaryLabel)[1]);
      setA(byId('btnBalanceText2'), 'x', half / 2);
      setVisible(byId('btnBalanceText2'), visible);
      setVisible(byId('balanceIcon'), !visible);
      setA(byId('balanceSpinner'), 'transform', 'translate(' + (primaryWidth - 12) + ' ' + (visible ? 58 : 40) + ')');
      byId('balancePrimary').setAttribute('aria-label', primaryLabel);
      setVisible(byId('btnBalanceCompanion'), visible);
      if (!visible) return;
      setA(byId('btnBalanceCompanion'), 'transform', 'translate(' + (half + 8) + ' 0)');
      setA(byId('companionBg'), 'width', half);
      setA(byId('companionText'), 'x', half / 2);
      setA(byId('companionText2'), 'x', half / 2);
      setA(byId('companionSpinner'), 'transform', 'translate(' + (half - 12) + ' 58)');
      const label = companion.label || companionConfig?.label || 'Action';
      const wording = companion.active
        ? ['Stop', Number.isFinite(companion.minutesLeft) ? Math.max(0, companion.minutesLeft) + ' min left' : label]
        : lines(label);
      setText(byId('companionText'), wording[0]);
      setText(byId('companionText2'), wording[1]);
      setA(byId('companionText2'), 'font-size', companion.active ? 13 : 18);
      byId('companionBg').setAttribute('fill', companion.active ? companion.activeColor : companion.color);
      byId('companionBg').style.opacity = companion.canAct ? '1' : '0.45';
      byId('btnBalanceCompanion').setAttribute('aria-label', (companion.active ? 'Stop ' : '') + label);
      byId('btnBalanceCompanion').setAttribute('aria-disabled', String(!companion.canAct));
      setText(byId('companionTitle'), companion.reason || label);
    }

    function setMoveBand(enabled) {
      appState.moveBand = Boolean(enabled);
      localStorage.setItem('frameoMoveBand', String(appState.moveBand));
      if (els.moveBandCheck) els.moveBandCheck.style.display = appState.moveBand ? '' : 'none';
      if (els.moveBandBox) {
        els.moveBandBox.setAttribute('fill', appState.moveBand ? '#0f766e' : '#071017');
        els.moveBandBox.setAttribute('stroke', appState.moveBand ? 'rgba(45,212,191,0.78)' : 'rgba(255,255,255,0.36)');
      }
    }

    function showModal(title, body, isHtml = false, options = {}) {
      setText(els.infoModalTitle, title);
      if (isHtml) {
        els.infoModalBody.innerHTML = body;
      } else {
        setText(els.infoModalBody, body);
      }
      if (els.infoModalClose) els.infoModalClose.textContent = options.closeLabel || 'Got it';
      if (els.infoModalConfirm) {
        els.infoModalConfirm.hidden = true;
        els.infoModalConfirm.onclick = null;
      }
      if (els.infoModal) els.infoModal.classList.remove('hidden');
    }

    function showConfirmModal(title, body, confirmLabel, onConfirm) {
      showModal(title, body, false, { closeLabel: 'Cancel' });
      if (!els.infoModalConfirm) return;
      els.infoModalConfirm.hidden = false;
      els.infoModalConfirm.textContent = confirmLabel || 'Continue';
      els.infoModalConfirm.onclick = () => {
        hideModal();
        onConfirm();
      };
    }

    function showAlarmModal(alarmPanel) {
      if (!alarmPanel) { showModal('Smoke & CO Alarms', 'Status unavailable.'); return; }
      var rows = alarmPanel.rooms.map(function(room) {
        var s = room.smoke === true ? 'ALARM' : room.smoke === false ? 'OK' : '—';
        var c = room.co === 'na' ? 'N/A' : room.co === true ? 'ALARM' : room.co === false ? 'OK' : '—';
        var sc = room.smoke === true ? '#f87171' : room.smoke === false ? '#4ade80' : '#94a3b8';
        var cc = room.co === 'na' ? '#475569' : room.co === true ? '#f87171' : room.co === false ? '#4ade80' : '#94a3b8';
        return '<tr>' +
          '<td style="padding:5px 14px 5px 0;font-weight:700">' + room.label + '</td>' +
          '<td style="padding:5px 14px 5px 0">Smoke: <b style="color:' + sc + '">' + s + '</b></td>' +
          '<td style="padding:5px 0">CO: <b style="color:' + cc + '">' + c + '</b></td>' +
          '</tr>';
      }).join('');
      showModal('Smoke & CO Alarms', '<table style="border-collapse:collapse;width:100%">' + rows + '</table>', true);
    }

    function applyAlarmPanel(alarmPanel) {
      if (!alarmPanel) return;
      const { anyActive, rooms } = alarmPanel;
      if (els.alarmCardFill) {
        els.alarmCardFill.setAttribute('fill', anyActive ? '#3b0a0a' : '#0f1d29');
        els.alarmCardFill.setAttribute('stroke', anyActive ? 'rgba(248,113,113,0.55)' : 'rgba(255,255,255,0.12)');
      }
      if (els.silenceBtnFill) {
        els.silenceBtnFill.setAttribute('fill', anyActive ? '#991b1b' : '#166534');
        if (anyActive) els.silenceBtnFill.classList.add('alarm-pulse');
        else els.silenceBtnFill.classList.remove('alarm-pulse');
      }
      if (els.silenceBtnText) {
        els.silenceBtnText.textContent = anyActive ? 'Silence Alarm' : 'No Smoke Detected';
        els.silenceBtnText.setAttribute('font-size', anyActive ? '18' : '15');
      }
      if (els.silenceCheckIcon) els.silenceCheckIcon.style.display = anyActive ? 'none' : '';
      if (els.silenceFireIcon) els.silenceFireIcon.style.display = anyActive ? '' : 'none';
      rooms.forEach((room, i) => {
        const anyAlarm = room.smoke === true || room.co === true;
        const allClear = room.smoke === false && (room.co === false || room.co === 'na');
        const sc = anyAlarm ? '#f87171' : allClear ? '#22c55e' : 'rgba(255,255,255,0.18)';
        if (alarmDots.smoke[i]) alarmDots.smoke[i].setAttribute('fill', sc);
        if (alarmStatusEls[i]) {
          const smokeAlarm = room.smoke === true;
          const coAlarm = room.co === true;
          const allClear = room.smoke === false && (room.co === false || room.co === 'na');
          const txt = smokeAlarm ? 'Smoke!' : coAlarm ? 'CO!' : allClear ? 'Clear' : '--';
          const clr = (smokeAlarm || coAlarm) ? '#f87171' : allClear ? '#22c55e' : 'rgba(255,255,255,0.35)';
          alarmStatusEls[i].textContent = txt;
          alarmStatusEls[i].setAttribute('fill', clr);
        }
      });
    }

    function hideModal() {
      if (els.infoModal) els.infoModal.classList.add('hidden');
    }

    function setRoomMetrics(node, room) {
      const hasHumidity = Number.isFinite(room.humidity);
      const hasBattery = Number.isFinite(room.battery);
      const fallback = !hasHumidity && !hasBattery && room.id === 'mini' ? 'Thermostat' : '';

      setVisible(node.humGroup, hasHumidity || Boolean(fallback));
      setVisible(node.humIcon, hasHumidity);
      if (node.hum) node.hum.setAttribute('x', hasHumidity ? '26' : '0');
      setText(node.hum, hasHumidity ? pct(room.humidity) : fallback);

      setVisible(node.batteryGroup, hasBattery);
      setText(node.battery, hasBattery ? room.battery + '%' : '');
    }

    function setRoomExtra(node, room) {
      const miniStatus = room.miniStatus || null;
      setVisible(node.extra, !miniStatus);
      setText(node.extra, miniStatus ? '' : room.extra || '');

      setVisible(node.miniFanGroup, Boolean(miniStatus));
      setVisible(node.miniCompressorGroup, Boolean(miniStatus));
      setFittedText(node.miniFan, miniStatus ? miniStatus.fan || '--' : '', 62, 13, 11);
      setFittedText(node.miniCompressor, miniStatus ? miniStatus.compressor || '--' : '', 54, 13, 11);
    }

    // A room with a companion reading splits into two tiles while the server
    // sends one: stacked in the landscape card, side by side in the flat
    // portrait row. The tiles are drawn over a hidden card, sized from the
    // card's current width and height so layout edits and portrait both work.
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const ROOM_SPLIT_GAP = 8;
    const ROOM_FULL_PARTS = ['fill', 'dot', 'name', 'temp', 'humGroup', 'batteryGroup', 'extra', 'miniFanGroup', 'miniCompressorGroup'];

    function svgNode(parent, tag, attrs, className) {
      const el = document.createElementNS(SVG_NS, tag);
      for (const key of Object.keys(attrs || {})) el.setAttribute(key, attrs[key]);
      if (className) el.setAttribute('class', className);
      parent.appendChild(el);
      return el;
    }

    function buildRoomTile(parent, withDot) {
      const group = svgNode(parent, 'g', {});
      const tile = {
        group,
        rect: svgNode(group, 'rect', { rx: 8, stroke: 'rgba(255,255,255,0.08)' }),
        dot: withDot ? svgNode(group, 'circle', { r: 9 }) : null,
        name: svgNode(group, 'text', { x: 18, y: 26, style: 'font-size:16px' }, 'label'),
        temp: svgNode(group, 'text', { x: 18, fill: '#fff', 'font-size': 34, 'font-weight': 900 }),
        metric: svgNode(group, 'g', {}),
        extra: svgNode(group, 'text', { x: 18 }, 'tiny')
      };
      tile.drop = svgNode(tile.metric, 'path', { d: 'M10 2 C6 7 3 10.8 3 14.2 C3 18.3 6.1 21 10 21 C13.9 21 17 18.3 17 14.2 C17 10.8 14 7 10 2 Z' }, 'metric-icon');
      tile.batteryBody = svgNode(tile.metric, 'rect', { x: 0, y: 4, width: 22, height: 13, rx: 3 }, 'metric-icon');
      tile.batteryTip = svgNode(tile.metric, 'path', { d: 'M25 8 L25 13' }, 'metric-icon');
      tile.value = svgNode(tile.metric, 'text', { y: 17 }, 'small');
      return tile;
    }

    function paintRoomTile(tile, x, y, w, h, data, fill, dotFill) {
      tile.group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
      tile.rect.setAttribute('width', w);
      tile.rect.setAttribute('height', h);
      tile.rect.setAttribute('fill', fill);
      if (tile.dot) {
        tile.dot.setAttribute('cx', w - 28);
        tile.dot.setAttribute('cy', 24);
        tile.dot.setAttribute('fill', dotFill);
      }
      const tempY = h - 30;
      setText(tile.name, data.label || '--');
      tile.temp.setAttribute('y', tempY);
      tile.temp.setAttribute('font-size', w < 220 ? 30 : 34);
      setText(tile.temp, temp(data.temp, 1));
      // One metric per tile: humidity if the reading has it, else battery.
      const hasHumidity = Number.isFinite(data.humidity);
      const hasBattery = !hasHumidity && Number.isFinite(data.battery);
      setVisible(tile.metric, hasHumidity || hasBattery);
      tile.metric.setAttribute('transform', 'translate(' + (w - 88) + ' ' + (tempY - 17) + ')');
      setVisible(tile.drop, hasHumidity);
      setVisible(tile.batteryBody, hasBattery);
      setVisible(tile.batteryTip, hasBattery);
      tile.value.setAttribute('x', hasBattery ? 36 : 26);
      setText(tile.value, hasHumidity ? pct(data.humidity) : hasBattery ? data.battery + '%' : '');
      tile.extra.setAttribute('y', h - 8);
      setText(tile.extra, data.extra || '');
    }

    function applyRoomCompanion(node, room, color) {
      const companion = room.companion || null;
      if (!companion) {
        if (!node.split) return;
        setVisible(node.split.group, false);
        for (const part of ['fill', 'dot', 'name', 'temp']) setVisible(node[part], true);
        return;
      }
      if (!node.split) {
        const group = svgNode(node.group, 'g', {});
        node.split = { group, primary: buildRoomTile(group, true), second: buildRoomTile(group, false) };
      }
      const width = Number(node.fill.getAttribute('width')) || 226;
      const height = Number(node.fill.getAttribute('height')) || 208;
      const stacked = height >= 150;
      const tileW = stacked ? width : Math.floor((width - ROOM_SPLIT_GAP) / 2);
      const tileH = stacked ? Math.floor((height - ROOM_SPLIT_GAP) / 2) : height;
      const base = node.fill.dataset.panelBackground || color.room;
      paintRoomTile(node.split.primary, 0, 0, tileW, tileH, room, base, color.fill);
      paintRoomTile(node.split.second, stacked ? 0 : tileW + ROOM_SPLIT_GAP, stacked ? tileH + ROOM_SPLIT_GAP : 0, tileW, tileH, companion, '#102131', null);
      for (const part of ROOM_FULL_PARTS) setVisible(node[part], false);
      setVisible(node.split.group, true);
    }

    function compactTime(iso) {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '--';
      return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }

    function heatColor(tempValue, comfort) {
      const heat = comfort.heat;
      const cool = comfort.cool;
      const center = Number.isFinite(heat) && Number.isFinite(cool) ? (heat + cool) / 2 : comfort.center;
      const halfBand = Number.isFinite(heat) && Number.isFinite(cool) ? Math.max((cool - heat) / 2, 1) : 2;

      if (!Number.isFinite(tempValue) || !Number.isFinite(center)) {
        return { fill: '#1f2937', room: '#14212d', opacity: '0.05' };
      }

      const delta = tempValue - center;
      const strength = Math.min(Math.abs(delta) / halfBand, 1);
      if (delta > 0.4) {
        return {
          fill: '#f87171',
          room: mix('#14212d', '#7f1d1d', 0.3 + strength * 0.42),
          opacity: String(0.18 + strength * 0.28)
        };
      }
      if (delta < -0.4) {
        return {
          fill: '#38bdf8',
          room: mix('#14212d', '#075985', 0.3 + strength * 0.42),
          opacity: String(0.18 + strength * 0.28)
        };
      }
      return {
        fill: '#22c55e',
        room: mix('#14212d', '#166534', 0.34),
        opacity: '0.18'
      };
    }

    function mix(a, b, amount) {
      const left = hex(a);
      const right = hex(b);
      const out = left.map((value, index) => Math.round(value + (right[index] - value) * amount));
      return '#' + out.map(value => value.toString(16).padStart(2, '0')).join('');
    }

    function hex(value) {
      const clean = value.replace('#', '');
      return [0, 2, 4].map(index => parseInt(clean.slice(index, index + 2), 16));
    }

    // applyAlarm needs this for any state other than armed/disarmed. Without
    // it an unavailable alarm threw on every refresh and left the whole panel
    // on placeholders.
    function titleCase(value) {
      return String(value || '')
        .replace(/_/g, ' ')
        // Double-escaped: this string is inside a template literal, so a single
        // backslash would reach the browser stripped (\\b\\w -> bw).
        .replace(/\\b\\w/g, letter => letter.toUpperCase());
    }

    function applyAlarm(alarm) {
      const raw = String(alarm && alarm.state || 'unknown');
      const armed = raw.startsWith('armed');
      const pending = raw === 'arming' || raw === 'pending';
      const label = armed ? 'Armed' : raw === 'disarmed' ? 'Disarmed' : titleCase(raw);
      setText(els.blinkState, label);
      setText(els.blinkHint, armed ? 'Tap to disarm' : pending ? 'Changing state' : 'Tap to arm');
      if (els.blinkCard) {
        els.blinkCard.setAttribute('fill', armed ? '#7f1d1d' : pending ? '#854d0e' : '#065f46');
      }
    }

    function applySystem(metrics) {
      const cpuTemp = Number.isFinite(metrics.cpuTemp) ? metrics.cpuTemp + '\u00b0C' : '--';
      const ddrTemp = Number.isFinite(metrics.ddrTemp) ? metrics.ddrTemp + '\u00b0C' : '--';
      const ram = Number.isFinite(metrics.ramUsed) ? metrics.ramUsed + '% RAM' : 'RAM --';
      const disk = Number.isFinite(metrics.diskUsed) ? metrics.diskUsed + '% disk' : 'disk --';
      const load = Number.isFinite(metrics.cpuLoad) ? 'load ' + metrics.cpuLoad.toFixed(2) : 'load --';
      setFittedText(els.systemTemps, 'CPU ' + cpuTemp + ' / DDR ' + ddrTemp, 212, 28, 22);
      setText(els.systemLoad, ram + ' | ' + disk + ' | ' + load);
      if (els.systemCard) {
        const hot = Number.isFinite(metrics.cpuTemp) && metrics.cpuTemp >= 65 || Number.isFinite(metrics.ddrTemp) && metrics.ddrTemp >= 65;
        const warm = Number.isFinite(metrics.cpuTemp) && metrics.cpuTemp >= 55 || Number.isFinite(metrics.ddrTemp) && metrics.ddrTemp >= 55;
        els.systemCard.setAttribute('stroke', hot ? 'rgba(248,113,113,0.68)' : warm ? 'rgba(251,191,36,0.56)' : 'rgba(255,255,255,0.08)');
      }
    }

    function applyLayoutCards(cards) {
      (cards || []).forEach(card => {
        const value = document.getElementById('layoutValue-' + card.id);
        const secondary = document.getElementById('layoutSecondary-' + card.id);
        setText(value, card.value || '--');
        setText(secondary, card.secondary || '');
      });
    }

    function applyLayoutCardsGeometry(portrait) {
      let nextY = 2050;
      layoutCardsConfig.forEach(card => {
        const group = document.getElementById('layoutCard-' + card.id);
        if (!group) return;
        const customPortrait = layoutResponsive === 'custom' && card.portrait && Number.isFinite(Number(card.portrait.x));
        const box = portrait
          ? customPortrait
            ? { ...card.portrait, y: 2050 + Number(card.portrait.y || 0) }
            : { x: 32, y: nextY, w: 456, h: Math.max(88, Math.min(150, Number(card.h) || 132)) }
          : card;
        const x = Number(box.x), y = Number(box.y), w = Number(box.w), h = Number(box.h);
        if (![x, y, w, h].every(Number.isFinite)) return;
        group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        const rectangles = group.querySelectorAll('rect');
        if (rectangles[0]) { rectangles[0].setAttribute('width', String(w)); rectangles[0].setAttribute('height', String(h)); }
        if (rectangles[1]) rectangles[1].setAttribute('width', String(w));
        const texts = group.querySelectorAll('text');
        if (texts[0]) texts[0].setAttribute('y', String(Math.min(h - 28, 34)));
        if (texts[1]) texts[1].setAttribute('y', String(Math.min(h - 10, Math.max(62, Number(card.titleSize) + Number(card.valueSize) + 18))));
        if (texts[2]) texts[2].setAttribute('y', String(h - 14));
        if (portrait) nextY = Math.max(nextY, y + h + 16);
      });
      if (portrait && layoutCardsConfig.length) {
        const height = Math.max(2050, nextY + 8);
        setA(dashSvg, 'viewBox', '0 0 520 ' + height);
        if (els.connection) { setA(els.connection, 'x', '508'); setA(els.connection, 'y', String(height - 20)); }
      }
    }

    function applyState(data) {
      appState.latest = data;
      applyBalanceCompanion();
      const colors = modeColors[data.mode.type] || modeColors.hold;
      els.modeGradA.setAttribute('stop-color', colors[0]);
      els.modeGradB.setAttribute('stop-color', colors[1]);

      setModeText(data.mode.label);
      setModeTimer(data.mode.timer);
      applyAlarm(data.alarm);
      applyAlarmPanel(data.alarmPanel);
      applySystem(data.metrics);
      setText(els.band, Number.isFinite(data.comfort.heat) && Number.isFinite(data.comfort.cool) ? data.comfort.heat + ' - ' + data.comfort.cool + ' F' : '--');
      setText(els.outside, temp(data.metrics.outsideTemp, 0));

      const target = Number.isFinite(data.comfort.center) ? data.comfort.center.toFixed(data.comfort.center % 1 ? 1 : 0) + ' F' : '--';
      setText(els.targetMain, target);
      setText(els.targetDetail, data.comfort.status + ' | ' + data.mode.detail);
      setText(els.roomsSubtitle, ' • Average ' + temp(data.metrics.averageTemp, 1) + ' | updated ' + compactTime(data.updatedAt));
      setText(els.connection, data.ok ? 'live ' + compactTime(data.updatedAt) : 'error');
      applyLayoutCards(data.layoutCards);

      for (const [index, room] of (data.rooms || []).entries()) {
        const node = roomNodes[index];
        if (!node) continue;
        const color = heatColor(room.temp, data.comfort);
        node.fill.setAttribute('fill', node.fill.dataset.panelBackground || color.room);
        node.dot.setAttribute('fill', color.fill);
        setText(node.name, room.label || '--');
        setText(node.temp, temp(room.temp, 1));
        setRoomMetrics(node, room);
        setRoomExtra(node, room);
        applyRoomCompanion(node, room, color);
      }

      const sock = data.sock || {};
      setText(els.sockStatus, sock.status || '--');
      const oxygenValue = Number.isFinite(sock.oxygen) ? sock.oxygen + '%' : Number.isFinite(sock.oxygenAverage) ? sock.oxygenAverage + '%' : '--';
      setFittedText(els.sockHeart, Number.isFinite(sock.heart) ? sock.heart + ' bpm' : '--', 80);
      setFittedText(els.sockOxygen, oxygenValue, 54);
      setFittedText(els.sockBattery, Number.isFinite(sock.battery) ? sock.battery + '%' : '--', 58);
      setText(els.sockSignal, Number.isFinite(sock.signal) ? sock.signal + ' dBm' : '');
      if (els.sockFill) {
        els.sockFill.setAttribute('fill', sock.alert || sock.disconnected ? '#3b111d' : sock.charging ? '#1f2937' : '#0a1620');
        els.sockFill.setAttribute('stroke', sock.alert || sock.disconnected ? 'rgba(248,113,113,0.55)' : 'rgba(255,255,255,0.08)');
      }
    }

    async function refresh() {
      try {
        const response = await fetch('/state', { cache: 'no-store' });
        const data = await response.json();
        applyState(data);
      } catch (error) {
        els.connection.textContent = 'reconnecting';
      }
    }

    function balanceModalCopy(kind, fallback) {
      const modal = balanceActionConfig[kind] || {};
      return {
        enabled: modal.enabled === true,
        title: modal.title || fallback.title,
        body: modal.body || fallback.body,
        confirmLabel: modal.confirmLabel || fallback.confirmLabel || 'Continue'
      };
    }

    function layoutActionModalCopy(id, kind, fallback) {
      const card = layoutActionCards.find(item => item.id === id);
      const modal = card?.action?.[kind] || {};
      return {
        enabled: modal.enabled === true,
        title: modal.title || fallback.title,
        body: modal.body || fallback.body,
        confirmLabel: modal.confirmLabel || fallback.confirmLabel || 'Continue'
      };
    }

    async function action(name, options = {}, confirmed = false) {
      if (name === 'showAlarms') {
        showAlarmModal(appState.latest && appState.latest.alarmPanel);
        return;
      }

      if (pendingActions.has(name === 'layoutCard' ? 'layout-' + options.id : name)) return;

      if (name === 'balanceCompanion') {
        const companion = appState.latest?.balance?.companion;
        if (!companion?.visible || !companion.canAct || !appState.latest?.ok) {
          showModal(companionConfig?.failure?.title || 'Action unavailable',
            !appState.latest?.ok ? 'Home Assistant is unavailable. Try again once the panel reconnects.' : (!companion?.visible ? 'This action is unavailable right now.' : companion.reason));
          return;
        }
        if (confirmed && typeof options.expectedActive === 'boolean' && options.expectedActive !== companion.active) {
          showModal(companionConfig?.failure?.title || 'Action unavailable', 'The action status changed. Check the button and tap again.');
          return;
        }
        if (!confirmed && !companion.active && companionConfig?.confirm?.enabled) {
          const confirm = companionConfig.confirm;
          showConfirmModal(confirm.title, confirm.body || companion.reason, confirm.confirmLabel, () => action(name, { ...options, expectedActive: companion.active }, true));
          return;
        }
        options = { ...options, expectedActive: companion.active };
      }

      if (name === 'assist' && balanceActionConfig.requireReady && appState.latest?.balance && !appState.latest.balance.canRun) {
        const balance = appState.latest.balance;
        const failure = balanceModalCopy('failure', { title: 'Balance Rooms unavailable', body: balance.reason + ' ' + balance.detail + '.' });
        if (failure.enabled) showModal(failure.title, failure.body);
        return;
      }

      if (name === 'assist' && !confirmed) {
        const confirm = balanceModalCopy('confirm', { title: 'Balance Rooms?', body: 'Run the configured airflow-balance action now?', confirmLabel: 'Run balance' });
        if (confirm.enabled) {
          showConfirmModal(confirm.title, confirm.body, confirm.confirmLabel, () => action('assist', options, true));
          return;
        }
      }

      if (name === 'layoutCard' && !confirmed) {
        const confirm = layoutActionModalCopy(options.id, 'confirm', {
          title: 'Run action?', body: 'Run this Home Assistant action now?', confirmLabel: 'Run action'
        });
        if (confirm.enabled) {
          showConfirmModal(confirm.title, confirm.body, confirm.confirmLabel, () => action('layoutCard', options, true));
          return;
        }
      }

      els.connection.textContent = 'sending';
      pendingActions.add(name === 'layoutCard' ? 'layout-' + options.id : name);
      setPending(name === 'layoutCard' ? 'layout-' + options.id : name, true);
      try {
        const response = await fetch('/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, ...options })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Action failed');
        await refresh();
        if (name === 'balanceCompanion' && companionConfig?.success?.enabled) {
          showModal(companionConfig.success.title, companionConfig.success.body);
        }
        if (name === 'assist') {
          const success = balanceModalCopy('success', { title: 'Balance Rooms', body: 'The balance action was sent to Home Assistant.' });
          if (success.enabled) showModal(success.title, success.body);
        }
        if (name === 'layoutCard') {
          const success = layoutActionModalCopy(options.id, 'success', {
            title: 'Action complete', body: 'Home Assistant accepted the action.'
          });
          if (success.enabled) showModal(success.title, success.body);
        }
      } catch (error) {
        els.connection.textContent = 'action failed';
        if (name === 'balanceCompanion' && companionConfig?.failure?.enabled) {
          showModal(companionConfig.failure.title, error.message || companionConfig.failure.body);
        }
        if (name === 'assist') {
          const failure = balanceModalCopy('failure', { title: 'Balance Rooms failed', body: error.message || 'Home Assistant could not run the balance action.' });
          if (failure.enabled) showModal(failure.title, failure.body);
        }
        if (name === 'layoutCard') {
          const failure = layoutActionModalCopy(options.id, 'failure', {
            title: 'Action failed', body: error.message || 'Home Assistant could not run the action.'
          });
          if (failure.enabled) showModal(failure.title, failure.body || error.message || 'Home Assistant could not run the action.');
        }
      } finally {
        pendingActions.delete(name === 'layoutCard' ? 'layout-' + options.id : name);
        setPending(name === 'layoutCard' ? 'layout-' + options.id : name, false);
      }
    }

    document.querySelectorAll('[data-action]').forEach(node => {
      node.addEventListener('pointerup', event => {
        const name = node.dataset.action;
        action(name.startsWith('layout-') ? 'layoutCard' : name, {
          id: name.startsWith('layout-') ? node.dataset.layoutActionId : undefined,
          moveBand: appState.moveBand && (node.dataset.action === 'cooler' || node.dataset.action === 'warmer')
        });
        event.preventDefault();
      });
    });

    document.querySelectorAll('[data-toggle="moveBand"]').forEach(node => {
      node.addEventListener('pointerup', event => {
        setMoveBand(!appState.moveBand);
        event.preventDefault();
      });
    });

    ['balancePrimary', 'btnBalanceCompanion'].forEach(id => {
      byId(id).addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          action(byId(id).dataset.action);
        }
      });
    });

    els.infoModalClose.addEventListener('click', hideModal);
    els.infoModal.addEventListener('pointerup', event => {
      if (event.target === els.infoModal) hideModal();
    });

    els.camerasButton.addEventListener('pointerup', event => {
      window.location.href = (window.IB || '') + '/cameras';
      event.preventDefault();
    });

    const settingsButton = document.getElementById('settingsButton');
    if (settingsButton) {
      settingsButton.addEventListener('pointerup', event => {
        window.location.href = (window.IB || '') + '/hvac-settings';
        event.preventDefault();
      });
    }

    // Responsive layout: landscape (the frame/desktop/tablet) keeps the native
    // 1280x800 design untouched; portrait phones get a tall, single-column
    // stack. Both layouts reuse the same element ids, so the render code above
    // is unaffected — applyLayout only repositions/resizes existing nodes.
    // Original attribute values are cached the first time we change them so
    // landscape can be restored exactly.
    const dashSvg = document.getElementById('dash');
    const portraitMedia = window.matchMedia('(max-aspect-ratio: 1 / 1)');
    const attrCache = new Map();
    function byId(id) { return document.getElementById(id); }
    function setA(node, attr, value) {
      if (!node) return;
      let store = attrCache.get(node);
      if (!store) { store = {}; attrCache.set(node, store); }
      if (!(attr in store)) store[attr] = node.getAttribute(attr);
      node.setAttribute(attr, value);
    }
    function restoreLayout() {
      attrCache.forEach((store, node) => {
        for (const attr in store) {
          const original = store[attr];
          if (original === null) node.removeAttribute(attr);
          else node.setAttribute(attr, original);
        }
      });
    }
    // Headers grouped by the scale of the group they sit in, so they all end
    // up the same on-screen size in portrait. 24px for un-scaled groups; the
    // Family-target group is rendered at scale 1.1481, so its headers use
    // 24 / 1.1481 ~= 21px to match.
    const headersScale1 = ['hdrBlink', 'hdrMode', 'hdrComfort', 'hdrOutside', 'hdrHaBox', 'roomsTitleLabel'];
    const headersScaled = ['hdrFamily', 'hdrSock'];
    function applyPortrait() {
      // Top status cards -> 2x2 grid (HA box drops to the very bottom).
      setA(byId('topCard0'), 'transform', 'translate(12 12)');
      setA(byId('topCard1'), 'transform', 'translate(266 12)');
      setA(byId('topCard2'), 'transform', 'translate(12 134)');
      setA(byId('topCard3'), 'transform', 'translate(266 134)');
      // Family target -> full width via a uniform scale to 496, directly below.
      setA(byId('controls'), 'transform', 'translate(12 270) scale(1.1481)');
      // Rooms & thermostats -> single column, full width, same 32px side
      // padding as the Family-target buttons.
      setA(byId('roomsPanel'), 'transform', 'translate(12 1000)');
      setA(byId('roomsBg'), 'width', '496');
      setA(byId('roomsBg'), 'height', '904');
      setA(byId('roomsTitle'), 'y', '52');
      const cardY = [78, 174, 270, 366, 462, 558];
      for (let i = 0; i < 6; i += 1) {
        setA(byId('roomCard' + i), 'transform', 'translate(32 ' + cardY[i] + ')');
        setA(byId('roomFill' + i), 'width', '432');
        setA(byId('roomFill' + i), 'height', '88');
        setA(byId('roomName' + i), 'x', '16');
        setA(byId('roomName' + i), 'y', '28');
        setA(byId('roomDot' + i), 'cx', '408');
        setA(byId('roomDot' + i), 'cy', '22');
        setA(byId('roomDot' + i), 'r', '10');
        setA(byId('roomTemp' + i), 'x', '16');
        setA(byId('roomTemp' + i), 'y', '74');
        setA(byId('roomTemp' + i), 'font-size', '38');
        // Bigger humidity/battery metrics (icon + value scaled up).
        setA(byId('roomHumGroup' + i), 'transform', 'translate(150 14) scale(1.3)');
        setA(byId('roomBatteryGroup' + i), 'transform', 'translate(290 14) scale(1.3)');
        setA(byId('roomExtra' + i), 'x', '150');
        setA(byId('roomExtra' + i), 'y', '74');
      }
      setA(byId('roomMiniFanGroup4'), 'transform', 'translate(150 58) scale(1.15)');
      setA(byId('roomMiniCompressorGroup4'), 'transform', 'translate(300 58) scale(1.15)');
      // Action buttons -> full width, stacked, 32px side padding.
      setA(byId('btnBalance'), 'transform', 'translate(32 662)');
      setA(byId('balanceBg'), 'width', '432');
      setA(byId('btnBalanceText'), 'x', '216');
      setA(byId('btnAlarms'), 'transform', 'translate(32 740)');
      setA(byId('alarmCardFill'), 'width', '432');
      setA(byId('alarmInner'), 'transform', 'translate(108 0)');
      setA(byId('btnSilence'), 'transform', 'translate(32 818)');
      setA(byId('silenceBtnFill'), 'width', '432');
      setA(byId('silenceBtnText'), 'x', '200');
      setA(byId('silenceCheckIcon'), 'transform', 'translate(400 35)');
      setA(byId('silenceFireIcon'), 'transform', 'translate(400 35)');
      // Appliance (HA box) temps -> very bottom, full width.
      setA(byId('topCard4'), 'transform', 'translate(12 1920)');
      setA(byId('systemCard'), 'width', '496');
      // Canvas + connection label.
      setA(dashSvg, 'viewBox', '0 0 520 2050');
      if (els.connection) {
        setA(els.connection, 'x', '508');
        setA(els.connection, 'y', '2030');
      }
    }
    function applyLayout() {
      const portrait = portraitMedia.matches;
      // Uniform header sizes + hidden rooms subtitle go through .style because
      // a CSS class beats a presentation attribute (and the attr cache can't
      // track style). Empty string restores the stylesheet default.
      headersScale1.forEach(id => { const n = byId(id); if (n) n.style.fontSize = portrait ? '24px' : ''; });
      headersScaled.forEach(id => { const n = byId(id); if (n) n.style.fontSize = portrait ? '21px' : ''; });
      const subtitle = byId('roomsSubtitle');
      if (subtitle) subtitle.style.display = portrait ? 'none' : '';
      if (portrait) applyPortrait();
      else {
        restoreLayout();
        applyConfiguredRoomLayout();
        applyConfiguredNativeLayout();
      }
      applyLayoutCardsGeometry(portrait);
      applyBalanceCompanion();
    }
    if (portraitMedia.addEventListener) portraitMedia.addEventListener('change', applyLayout);
    else if (portraitMedia.addListener) portraitMedia.addListener(applyLayout);
    applyLayout();

    setMoveBand(appState.moveBand);
    refresh();
    setInterval(refresh, 1000);
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function jsValue(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function frameoDeviceBootstrapScript() {
  return `<script>
    // Fully Kiosk exposes runCommand to the Android shell. On the Frameo this
    // flips the USB OTG PHY into host mode so the USB microphone enumerates
    // after boot or reconnect. The tiny ALSA mixer reset keeps the USB mic from
    // coming back as a silent input after Android audio restarts, and wakes the
    // tablet speaker path for live camera audio. SimpleSSHD is only started on
    // the mic-test/debug path so the frame is not left serving SSH just because
    // the dashboard is open.
    (function bootstrapFrameoDevice() {
      if (typeof fully === 'undefined' || typeof fully.runCommand !== 'function') return;
      const run = command => {
        try {
          fully.runCommand(command);
        } catch (error) {}
      };
      const refreshAudio = () => {
        run("/system/xbin/su 0 sh -c 'echo host > /sys/devices/platform/ff2c0000.syscon/ff2c0000.syscon:usb2-phy@100/otg_mode; tinymix -D 0 0 SPK; tinymix -D 1 1 1; tinymix -D 1 2 16; tinymix -D 1 3 1; tinymix -D 1 4 1'");
      };
      window.refreshFrameoAudioHardware = refreshAudio;
      const params = new URLSearchParams(window.location.search);
      const startSsh = window.location.pathname === '/mic-test'
        || params.get('ssh') === '1'
        || localStorage.getItem('frameoSshAutostart') === 'true';
      if (startSsh) {
        run('am broadcast -a org.galexander.sshd.START -n org.galexander.sshd/.StartReceiver');
        if (localStorage.getItem('frameoSshKeepAlive') !== 'true') {
          setTimeout(() => run('/system/xbin/su 0 am force-stop org.galexander.sshd'), 10 * 60 * 1000);
        }
      }
      refreshAudio();
      setTimeout(refreshAudio, 1500);
      setTimeout(refreshAudio, 5000);
      run("/system/xbin/su 0 sh -c 'pgrep -f screen-dim.sh >/dev/null 2>&1 || nohup sh /data/local/screen-dim.sh >/data/local/tmp/screen-dim.log 2>&1 </dev/null &'");
      if (!sessionStorage.getItem('frameoHandedOff')) {
        sessionStorage.setItem('frameoHandedOff', '1');
        setTimeout(function() {
          try { fully.startApplication('net.frameo.frame'); } catch(e) {}
        }, 15000);
      }
      const autoSwitch = localStorage.getItem('panelAutoSwitch') === 'true';
      if (autoSwitch) {
        const switchApp = localStorage.getItem('panelAutoSwitchApp') || 'net.frameo.frame';
        const switchMs = Math.max(1, parseFloat(localStorage.getItem('panelAutoSwitchMinutes')) || 5) * 60 * 1000;
        let switchTimer = null;
        const resetSwitch = function() {
          if (switchTimer) clearTimeout(switchTimer);
          switchTimer = setTimeout(function() {
            try { fully.startApplication(switchApp); } catch(e) {}
          }, switchMs);
        };
        document.addEventListener('pointerdown', resetSwitch, { passive: true });
        resetSwitch();
      }
    })();
  </script>`;
}

// ── Blink live-view proxy UI ───────────────────────────────────────────────
// The status modal and restart control return '' unless proxy status is
// configured, so the cameras page renders exactly as it did before this
// section existed.

function blinkOpsStyles() {
  if (!blinkOpsEnabled()) return '';
  return `    .modal-backdrop {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(2,6,23,0.72);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 50;
    }
    .modal-backdrop.hidden {
      display: none;
    }
    .hidden {
      display: none !important;
    }
    .modal {
      width: min(440px, 92vw);
      max-height: 84vh;
      overflow-y: auto;
      background: #0f1d29;
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 12px;
      padding: 20px 22px;
      box-shadow: 0 20px 60px rgba(0,0,0,0.5);
    }
    .modal h2 {
      margin: 0 0 6px;
      font-size: 20px;
      font-weight: 900;
    }
    .modal h3 {
      margin: 16px 0 4px;
      font-size: 14px;
      font-weight: 850;
      color: rgba(248,250,252,0.6);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .modal h3:first-of-type {
      margin-top: 8px;
    }
    .modal .row {
      display: flex;
      justify-content: space-between;
      gap: 14px;
      padding: 7px 0;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      font-size: 14px;
    }
    .modal .row:last-child {
      border-bottom: 0;
    }
    .modal .row .k {
      color: rgba(248,250,252,0.62);
    }
    .modal .row .v {
      font-weight: 800;
      text-align: right;
    }
    .modal-close, .modal-action {
      margin-top: 18px;
      width: 100%;
      padding: 11px;
      border: 0;
      border-radius: 8px;
      background: #334155;
      color: #fff;
      font-weight: 850;
      font-size: 15px;
      cursor: pointer;
    }
    .modal-action {
      margin-top: 10px;
      background: #0369a1;
    }
    .modal-action:active, .modal-close:active {
      opacity: 0.8;
    }
    .modal-action:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    .spinner {
      width: 48px;
      height: 48px;
      margin: 0 auto;
      border: 5px solid rgba(255,255,255,0.15);
      border-top-color: #38bdf8;
      border-radius: 50%;
      animation: proxySpin 0.8s linear infinite;
    }
    @keyframes proxySpin {
      to { transform: rotate(360deg); }
    }`;
}

function blinkOpsMarkup() {
  if (!blinkOpsEnabled()) return '';
  return `  <div id="tokenModal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="tokenModalTitle">
    <div class="modal">
      <h2 id="tokenModalTitle">Live View Proxy Status</h2>

      <h3>Live view proxy</h3>
      <div id="proxyStatusRows">
        <div class="row"><span class="k">Token expires in</span><span id="proxyExpires" class="v">--</span></div>
        <div class="row"><span class="k">Cameras</span><span id="proxyCameras" class="v">--</span></div>
        <div class="row"><span class="k">Service uptime</span><span id="proxyUptime" class="v">--</span></div>
        <div class="row"><span class="k">Watchdog restarts (30m)</span><span id="proxyWatchdogAttempts" class="v">--</span></div>
        <div class="row"><span class="k">Last watchdog restart</span><span id="proxyWatchdogLast" class="v">--</span></div>
      </div>
      <div id="proxyUnreachableRow" class="row hidden"><span class="k">Status</span><span id="proxyError" class="v">--</span></div>
      <button id="restartProxyButton" class="modal-action" type="button">Restart Proxy</button>

      <button id="tokenModalClose" class="modal-close" type="button">Close</button>
    </div>
  </div>

  <!-- Informational only: pointer-events:none lets taps through, so a stale
       proxy can never leave the camera buttons dead under a full-screen layer. -->
  <div id="proxyRefreshOverlay" class="modal-backdrop hidden" role="status" aria-live="polite" style="pointer-events:none">
    <div class="modal" style="text-align:center">
      <div class="spinner" aria-hidden="true"></div>
      <div id="proxyRefreshMessage" class="modal-body" style="margin:16px 0 0">Camera connection looks stale &mdash; reconnecting&hellip;</div>
    </div>
  </div>`;
}

function blinkOpsScript() {
  if (!blinkOpsEnabled()) return '';
  return `    document.getElementById('restartProxyButton').addEventListener('pointerup', async event => {
      event.preventDefault();
      const button = document.getElementById('restartProxyButton');
      if (button.disabled) return;
      button.disabled = true;
      proxyManualRestartAt = Date.now();
      const original = button.textContent;
      button.textContent = 'Restarting...';
      try {
        const result = await (await fetch('/cameras/blink-proxy-restart', { method: 'POST' })).json();
        button.textContent = result.ok ? 'Restarted' : 'Restart failed';
      } catch (error) {
        button.textContent = 'Restart failed';
      }
      loadTokenStatus();
      setTimeout(() => {
        button.textContent = original;
        button.disabled = false;
      }, 2000);
    });

    const tokenModal = document.getElementById('tokenModal');

    function fmtDuration(seconds) {
      if (!Number.isFinite(seconds)) return '--';
      const sign = seconds < 0 ? '-' : '';
      const total = Math.abs(Math.round(seconds));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      return sign + (hours > 0 ? hours + 'h ' + minutes + 'm' : minutes + 'm');
    }

    function fmtAgo(epochSeconds) {
      if (!epochSeconds) return 'never';
      const diff = Date.now() / 1000 - epochSeconds;
      if (diff < 60) return 'just now';
      if (diff < 3600) return Math.round(diff / 60) + ' min ago';
      return Math.round(diff / 3600) + ' hr ago';
    }

    function proxyIsUnhealthy(proxy) {
      if (!proxy.ok || proxy.ready === false) return true;
      if (Number.isFinite(proxy.token_seconds_remaining) && proxy.token_seconds_remaining <= 0) return true;
      if ((proxy.watchdog_attempts || 0) >= 3) return true;
      return false;
    }

    function updateStatusDots(proxy) {
      setAttr('proxyDot', 'fill', proxyIsUnhealthy(proxy) ? '#dc2626' : '#16a34a');
    }

    const proxyRefreshOverlay = document.getElementById('proxyRefreshOverlay');
    const proxyRefreshMessage = document.getElementById('proxyRefreshMessage');
    let proxyAutoRestartChecked = false;
    // Set when Restart Proxy is pressed on this page, so its own few seconds of
    // downtime are not mistaken for a stale proxy while the restart runs.
    let proxyManualRestartAt = 0;
    const PROXY_MANUAL_RESTART_QUIET_MS = 45000;
    // The server holds its answer for the re-check before it restarts anything,
    // so the full-screen overlay (which swallows every tap) waits for just
    // longer than that. A blip that clears by itself never shows it.
    const PROXY_OVERLAY_DELAY_MS = ${AUTO_PROXY_RESTART_RECHECK_MS} + 1500;
    // After a "recovered" answer, do not ask again for this long, so a proxy
    // that keeps blipping cannot make the page POST on every poll.
    let proxyAutoRestartRetryAt = 0;
    const PROXY_AUTO_RESTART_RETRY_MS = 60000;

    function showProxyRefreshOverlay(message) {
      proxyRefreshMessage.textContent = message;
      proxyRefreshOverlay.classList.remove('hidden');
    }

    function hideProxyRefreshOverlay() {
      proxyRefreshOverlay.classList.add('hidden');
    }

    // Mirrors proxyNeedsAutoRestart() on the server, minus its re-check wait,
    // so the page only asks for a restart (and only shows the overlay) when the
    // server would also call the proxy stale. proxyIsUnhealthy() keeps driving
    // the dot; it flags a proxy that is starting up, signing in or signed out.
    // The grace period is the server's PROXY_STARTUP_GRACE_SECONDS.
    function proxyLooksStaleForRestart(proxy) {
      if (!proxy.ok) return true;
      if (proxy.auth_state === 'authenticating' || proxy.auth_state === 'waiting_for_pin') return false;
      const uptime = proxy.process_uptime_seconds;
      if (Number.isFinite(uptime) && uptime >= 0 && uptime < ${PROXY_STARTUP_GRACE_SECONDS}) return false;
      if (proxy.ready === false) return proxy.auth_state !== 'idle';
      return Number.isFinite(proxy.token_seconds_remaining) && proxy.token_seconds_remaining <= 0;
    }

    // Acts at most once per page load: if the proxy looks stale, ask the
    // server to restart it (it re-checks and applies a cooldown). If that
    // turns into a real restart, a spinner overlay covers the page until it
    // finishes, up to the 30 s restart wait. Otherwise the family would stare
    // at broken snapshots until someone opens Blink Status and taps Restart
    // Proxy.
    async function checkAutoRestartProxy(proxy) {
      if (proxyAutoRestartChecked || !proxyLooksStaleForRestart(proxy)) return;
      // Still stale after the quiet period means the manual restart did not
      // help, and a later poll acts on it; nothing is spent by waiting.
      if (Date.now() - proxyManualRestartAt < PROXY_MANUAL_RESTART_QUIET_MS) return;
      if (Date.now() < proxyAutoRestartRetryAt) return;
      proxyAutoRestartChecked = true;
      const overlayTimer = setTimeout(() => {
        showProxyRefreshOverlay('Camera connection looks stale — reconnecting…');
      }, PROXY_OVERLAY_DELAY_MS);
      let message = 'Reconnected.';
      try {
        const response = await fetch('/cameras/blink-proxy-auto-restart', { method: 'POST' });
        const result = await response.json();
        if (!result.stale) {
          clearTimeout(overlayTimer);
          // Recovered on its own (or was never stale): nothing was restarted,
          // so a real fault later on this page load can still be acted on.
          proxyAutoRestartChecked = false;
          proxyAutoRestartRetryAt = Date.now() + PROXY_AUTO_RESTART_RETRY_MS;
          hideProxyRefreshOverlay();
          return;
        }
        if (result.skipped) {
          message = 'Still stale — a reconnect was already tried recently. Open Blink Status to retry now.';
        } else if (!result.ok) {
          message = 'Reconnect did not finish in time. Open Blink Status to retry.';
        }
      } catch (error) {
        message = 'Could not reach the panel service to reconnect.';
      }
      clearTimeout(overlayTimer);
      showProxyRefreshOverlay(message);
      await loadTokenStatus();
      setTimeout(hideProxyRefreshOverlay, 2500);
    }

    function renderTokenStatus(data) {
      const proxy = data.proxy || {};

      const proxyRows = document.getElementById('proxyStatusRows');
      const proxyUnreachableRow = document.getElementById('proxyUnreachableRow');
      if (proxy.ok) {
        proxyRows.classList.remove('hidden');
        proxyUnreachableRow.classList.add('hidden');
        setText('proxyExpires', fmtDuration(proxy.token_seconds_remaining));
        setText('proxyCameras', proxy.cameras_discovered + ' / ' + proxy.cameras_configured + ' configured');
        setText('proxyUptime', fmtDuration(proxy.process_uptime_seconds));
        setText('proxyWatchdogAttempts', String(proxy.watchdog_attempts || 0));
        setText('proxyWatchdogLast', fmtAgo(proxy.watchdog_last_restart));
      } else {
        proxyRows.classList.add('hidden');
        proxyUnreachableRow.classList.remove('hidden');
        setText('proxyError', 'Unreachable: ' + (proxy.error || 'unknown error'));
      }

      updateStatusDots(proxy);
      checkAutoRestartProxy(proxy);
    }

    async function loadTokenStatus() {
      try {
        const response = await fetch('/cameras/blink-token-status', { cache: 'no-store' });
        renderTokenStatus(await response.json());
      } catch (error) {
        // Keep showing the last known status; dots simply won't update this tick.
      }
    }

    function openTokenModal() {
      tokenModal.classList.remove('hidden');
      loadTokenStatus();
    }

    function closeTokenModal() {
      tokenModal.classList.add('hidden');
    }

    document.getElementById('blinkStatusButton').addEventListener('pointerup', event => {
      openTokenModal();
      event.preventDefault();
    });
    document.getElementById('tokenModalClose').addEventListener('click', closeTokenModal);
    tokenModal.addEventListener('pointerup', event => {
      if (event.target === tokenModal) closeTokenModal();
    });

    loadTokenStatus();
    setInterval(loadTokenStatus, 15000);`;
}

function cameraDashboardHtml(ib = '') {
  const cards = CAMERAS.map((camera, index) => {
    const col = index % 3;
    const row = Math.floor(index / 3);
    const x = 24 + col * 419;
    const y = 88 + row * 330;
    return `
      <g id="card-${camera.slug}" transform="translate(${x} ${y})">
        <rect id="cardFill-${camera.slug}" width="392" height="306" rx="8" fill="#0f1d29" stroke="rgba(255,255,255,0.1)"/>
        <text x="18" y="36" class="label">${escapeHtml(camera.label)}</text>
        <text id="temp-${camera.slug}" x="198" y="36" text-anchor="middle" class="tiny">--</text>
        <text id="battery-${camera.slug}" x="374" y="36" text-anchor="end" class="tiny">Battery --</text>
        <a href="${ib}/live/${camera.slug}">
          <image id="image-${camera.slug}" href="${ib}/camera/${camera.slug}/snapshot.jpg" x="14" y="58" width="364" height="178" preserveAspectRatio="xMidYMid slice"/>
          <rect x="14" y="58" width="364" height="178" rx="8" fill="transparent"/>
        </a>
        <rect x="14" y="58" width="364" height="178" rx="8" fill="none" stroke="rgba(255,255,255,0.12)"/>
        <g id="reload-${camera.slug}" visibility="hidden" pointer-events="none">
          <rect x="14" y="58" width="364" height="178" rx="8" fill="rgba(15,23,42,0.76)"/>
          <circle cx="196" cy="124" r="17" fill="none" stroke="rgba(255,255,255,0.24)" stroke-width="4"/>
          <path d="M196 107 A17 17 0 0 1 213 124" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linecap="round">
            <animateTransform attributeName="transform" type="rotate" from="0 196 124" to="360 196 124" dur="0.9s" repeatCount="indefinite"/>
          </path>
          <text x="196" y="160" text-anchor="middle" fill="#fff" font-size="15" font-weight="850">Reloading camera</text>
        </g>
        <rect id="motionPill-${camera.slug}" x="18" y="202" width="112" height="25" rx="6" fill="rgba(15,23,42,0.78)"/>
        <text id="motion-${camera.slug}" x="74" y="220" text-anchor="middle" class="tiny">Motion --</text>
        <g class="button camera-button" data-camera-action="snapshot" data-slug="${camera.slug}" transform="translate(14 252)">
          <rect width="112" height="38" rx="7" fill="#0ea5e9"/>
          <text x="56" y="25" text-anchor="middle" fill="#fff" font-size="14" font-weight="850">Snapshot</text>
        </g>
        <g class="button camera-button" data-camera-action="motion" data-slug="${camera.slug}" transform="translate(140 252)">
          <rect id="motionButton-${camera.slug}" width="112" height="38" rx="7" fill="#16a34a"/>
          <text x="56" y="25" text-anchor="middle" fill="#fff" font-size="14" font-weight="850">Motion</text>
        </g>
        <g class="button camera-button" data-camera-action="clips" data-slug="${camera.slug}" transform="translate(266 252)">
          <rect width="112" height="38" rx="7" fill="#4f46e5"/>
          <text x="56" y="25" text-anchor="middle" fill="#fff" font-size="14" font-weight="850">Clips</text>
        </g>
      </g>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <title>${escapeHtml(CAMERA_PANEL.title || 'Frameo Cameras')}</title>
  ${ingressHeadScript(ib)}
  <style>
    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      overflow: hidden;
      background: #071017;
      color: #f8fafc;
      font-family: Inter, Roboto, Arial, sans-serif;
      user-select: none;
      touch-action: manipulation;
    }
    svg {
      display: block;
      width: 100vw;
      height: 100vh;
      background: #071017;
    }
    text {
      letter-spacing: 0;
      pointer-events: none;
    }
    .label {
      fill: rgba(248,250,252,0.78);
      font-size: 20px;
      font-weight: 850;
    }
    .small {
      fill: rgba(248,250,252,0.76);
      font-size: 15px;
      font-weight: 700;
    }
    .tiny {
      fill: rgba(248,250,252,0.72);
      font-size: 13px;
      font-weight: 760;
    }
    .button {
      cursor: pointer;
    }
    .button:active rect {
      opacity: 0.76;
    }

${blinkOpsStyles()}
    /* Portrait phones: let the grid fill the width and scroll vertically
       instead of letterboxing. The reflow below stacks the cards. */
    @media (max-aspect-ratio: 1 / 1) {
      html, body {
        height: auto;
        min-height: 100%;
        overflow-x: hidden;
        overflow-y: auto;
        touch-action: pan-y;
      }
      svg#cameras {
        width: 100vw;
        height: auto;
      }
    }
  </style>
</head>
<body>
  <svg id="cameras" viewBox="0 0 1280 800" role="img" aria-label="Frameo camera snapshots">
    <defs>
      <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stop-color="#0b1f28"/>
        <stop offset="0.58" stop-color="#071017"/>
        <stop offset="1" stop-color="#05080c"/>
      </linearGradient>
    </defs>
    <rect width="1280" height="800" fill="url(#bg)"/>
    <text x="24" y="44" fill="#fff" font-size="30" font-weight="900">Cameras</text>
    <text id="cameraStatus" x="24" y="70" class="small">Static HA snapshots</text>
${blinkOpsEnabled()
      ? `    <g class="button" id="blinkStatusButton" transform="translate(608 20)">
      <rect width="144" height="52" rx="8" fill="#0369a1"/>
      <text x="72" y="38" text-anchor="middle" fill="#fff" font-size="17" font-weight="850">Blink Status</text>
      <circle id="proxyDot" cx="122" cy="12" r="5" fill="#16a34a" stroke="#0369a1" stroke-width="1.5"/>
    </g>`
      : ''}
    <g class="button" id="micTestButton" transform="translate(${blinkOpsEnabled() ? 776 : 944} 20)">
      <rect width="144" height="52" rx="8" fill="#0f766e"/>
      <text x="72" y="34" text-anchor="middle" fill="#fff" font-size="16" font-weight="850">Panel Admin</text>
    </g>
    <g class="button" id="backButton" transform="translate(${blinkOpsEnabled() ? 944 : 1112} 20)">
      <rect width="144" height="52" rx="8" fill="#334155"/>
      <text x="72" y="34" text-anchor="middle" fill="#fff" font-size="18" font-weight="850">Climate</text>
    </g>
    ${cards}
  </svg>
${blinkOpsMarkup()}
  <script>
    const slugs = ${JSON.stringify(CAMERAS.map(camera => camera.slug))};
    let refreshInFlight = false;
    const reloadingSlugs = new Set();
    const reloadTimers = new Map();
    const snapshotObjectUrls = new Map();
    const SNAPSHOT_FETCH_TIMEOUT_MS = 12000;

    function setText(id, value) {
      const node = document.getElementById(id);
      if (node) node.textContent = value;
    }

    function setAttr(id, name, value) {
      const node = document.getElementById(id);
      if (node) node.setAttribute(name, value);
    }

    function compactTime(iso) {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '--';
      return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }

    function applyCamera(camera) {
      setText('temp-' + camera.slug, camera.temp || '');
      setText('battery-' + camera.slug, camera.powerLabel || (camera.battery ? 'Battery ' + camera.battery : ''));
      const motionOn = camera.motion === 'on';
      const motionEnabled = camera.motionEnabled === 'on';
      setText('motion-' + camera.slug, motionOn ? 'Motion now' : motionEnabled ? 'Motion on' : 'Motion off');
      setAttr('motionPill-' + camera.slug, 'fill', motionOn ? '#dc2626' : motionEnabled ? '#166534' : '#334155');
      setAttr('motionButton-' + camera.slug, 'fill', motionEnabled ? '#16a34a' : '#475569');
      setAttr('cardFill-' + camera.slug, 'stroke', camera.batteryLow ? 'rgba(248,113,113,0.62)' : motionOn ? 'rgba(248,113,113,0.72)' : 'rgba(255,255,255,0.1)');
      setAttr('reload-' + camera.slug, 'visibility', reloadingSlugs.has(camera.slug) ? 'visible' : 'hidden');
    }

    function cameraNeedsBlinkReload(camera) {
      return camera.state === 'unavailable' || camera.state === 'unknown' || camera.snapshotAvailable === false;
    }

    function setReloading(slug, loading) {
      const existingTimer = reloadTimers.get(slug);
      if (existingTimer) {
        clearTimeout(existingTimer);
        reloadTimers.delete(slug);
      }

      if (loading) {
        reloadingSlugs.add(slug);
        reloadTimers.set(slug, setTimeout(() => {
          reloadingSlugs.delete(slug);
          reloadTimers.delete(slug);
          setAttr('reload-' + slug, 'visibility', 'hidden');
        }, 15000));
      } else {
        reloadingSlugs.delete(slug);
      }

      setAttr('reload-' + slug, 'visibility', loading ? 'visible' : 'hidden');
    }

    async function loadAndSwapSnapshot(slug) {
      const image = document.getElementById('image-' + slug);
      if (!image) return false;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), SNAPSHOT_FETCH_TIMEOUT_MS);
      try {
        const response = await fetch('/camera/' + encodeURIComponent(slug) + '/snapshot.jpg?ts=' + Date.now(), {
          cache: 'no-store',
          signal: controller.signal
        });
        if (!response.ok) throw new Error('snapshot fetch failed');

        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const previousObjectUrl = snapshotObjectUrls.get(slug);
        snapshotObjectUrls.set(slug, objectUrl);
        image.setAttribute('href', objectUrl);
        if (previousObjectUrl) setTimeout(() => URL.revokeObjectURL(previousObjectUrl), 1000);
        return true;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    async function refreshState() {
      if (refreshInFlight) return;
      refreshInFlight = true;
      try {
        const response = await fetch('/cameras/state', { cache: 'no-store' });
        const data = await response.json();
        const cameras = data.cameras || [];
        const needsReload = cameras.some(cameraNeedsBlinkReload);
        setText('cameraStatus', needsReload ? 'Blink snapshots unavailable' : 'Alarm ' + data.alarm.state + ' | live proxy ' + data.liveProxy + ' | updated ' + compactTime(data.updatedAt));
        for (const camera of cameras) applyCamera(camera);
      } catch (error) {
        setText('cameraStatus', 'reconnecting');
      } finally {
        refreshInFlight = false;
      }
    }

    async function refreshSnapshot(slug) {
      setText('cameraStatus', 'Refreshing ' + slug.replaceAll('_', ' '));
      setReloading(slug, true);
      try {
        const response = await fetch('/camera/' + encodeURIComponent(slug) + '/snapshot-refresh', { method: 'POST' });
        if (!response.ok) throw new Error('snapshot refresh failed');
        await loadAndSwapSnapshot(slug);
      } finally {
        setReloading(slug, false);
        await refreshState();
      }
    }

    async function toggleMotion(slug) {
      setText('cameraStatus', 'Toggling motion');
      const response = await fetch('/camera/' + encodeURIComponent(slug) + '/motion-toggle', { method: 'POST' });
      const camera = await response.json();
      applyCamera(camera);
      await refreshState();
    }

    document.querySelectorAll('[data-camera-action]').forEach(node => {
      node.addEventListener('pointerup', event => {
        const slug = node.dataset.slug;
        const action = node.dataset.cameraAction;
        if (action === 'snapshot') refreshSnapshot(slug).catch(() => setText('cameraStatus', 'snapshot failed'));
        if (action === 'motion') toggleMotion(slug).catch(() => setText('cameraStatus', 'motion failed'));
        if (action === 'clips') window.location.href = (window.IB || '') + '/clips/' + slug;
        event.preventDefault();
      });
    });

    document.getElementById('backButton').addEventListener('pointerup', event => {
      window.location.href = (window.IB || '') + '/';
      event.preventDefault();
    });

    document.getElementById('micTestButton').addEventListener('pointerup', event => {
      window.location.href = (window.IB || '') + '/mic-test';
      event.preventDefault();
    });

${blinkOpsScript()}

    // Portrait: single full-width column of cameras; landscape unchanged.
    (function () {
      const camerasSvg = document.getElementById('cameras');
      const portraitMedia = window.matchMedia('(max-aspect-ratio: 1 / 1)');
      const cache = new Map();
      function setA(node, attr, value) {
        if (!node) return;
        let store = cache.get(node);
        if (!store) { store = {}; cache.set(node, store); }
        if (!(attr in store)) store[attr] = node.getAttribute(attr);
        node.setAttribute(attr, value);
      }
      function restore() {
        cache.forEach((store, node) => {
          for (const attr in store) {
            const original = store[attr];
            if (original === null) node.removeAttribute(attr);
            else node.setAttribute(attr, original);
          }
        });
      }
      function applyLayout() {
        if (!portraitMedia.matches) { restore(); return; }
        setA(document.getElementById('blinkStatusButton'), 'transform', 'translate(16 84)');
        setA(document.getElementById('micTestButton'), 'transform', 'translate(188 84)');
        setA(document.getElementById('backButton'), 'transform', 'translate(360 84)');
        const top = 150;
        const step = 403;
        slugs.forEach((slug, i) => {
          setA(document.getElementById('card-' + slug), 'transform', 'translate(12 ' + (top + i * step) + ') scale(1.2653)');
        });
        setA(camerasSvg, 'viewBox', '0 0 520 ' + (top + slugs.length * step + 16));
      }
      if (portraitMedia.addEventListener) portraitMedia.addEventListener('change', applyLayout);
      else if (portraitMedia.addListener) portraitMedia.addListener(applyLayout);
      applyLayout();
    })();

    refreshState();
    setInterval(refreshState, 5000);
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

function liveHtml(slug, ib = '') {
  const camera = cameraConfig(slug);
  if (!camera) return null;
  const token = String(attr(camera.liveEntity, 'access_token', ''));
  // <img src> is not rewritten by the ingress shim (only fetch/XHR are), so the
  // prefix has to be in the markup or the backdrop 404s against HA's root.
  const snapshotUrl = `${ib}/camera/${camera.slug}/snapshot.jpg`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <title>${escapeHtml(camera.label)} Live</title>
  ${ingressHeadScript(ib)}
  <style>
    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      overflow: hidden;
      background: #030712;
      color: #fff;
      font-family: Inter, Roboto, Arial, sans-serif;
      user-select: none;
      touch-action: manipulation;
    }
    .stage {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
      inset: 0;
      display: grid;
      place-items: center;
      overflow: hidden;
      background: #030712;
    }
    .backdrop-fill {
      position: absolute;
      top: -24px;
      right: -24px;
      bottom: -24px;
      left: -24px;
      z-index: 0;
      width: calc(100% + 48px);
      height: calc(100% + 48px);
      object-fit: cover;
      filter: blur(16px) saturate(0.9);
      opacity: 0.62;
    }
    .snapshot {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
      inset: 0;
      z-index: 1;
      width: 100%;
      height: 100%;
      object-fit: contain;
      opacity: 0.68;
    }
    video {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
      inset: 0;
      z-index: 2;
      width: 100%;
      height: 100%;
      object-fit: contain;
      background: transparent;
      opacity: 0;
      transition: opacity 0.16s linear;
    }
    video.ready {
      opacity: 1;
      background: #030712;
    }
    .shade {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
      inset: 0;
      z-index: 3;
      background:
        linear-gradient(rgba(3,7,18,0.16), rgba(3,7,18,0.02) 42%, rgba(3,7,18,0.74)),
        radial-gradient(circle at center, rgba(15,23,42,0), rgba(3,7,18,0.36));
      pointer-events: none;
    }
    .overlay {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
      inset: 0;
      z-index: 4;
      display: grid;
      place-items: center;
      padding: 28px 28px 126px;
      text-align: center;
      background: rgba(3,7,18,0.22);
      transition: opacity 0.16s linear;
    }
    .overlay.hidden {
      opacity: 0;
      pointer-events: none;
    }
    .panel {
      display: grid;
      gap: 14px;
      justify-items: center;
      max-width: min(620px, calc(100vw - 48px));
      padding: 18px 22px;
      border-radius: 8px;
      background: rgba(3,7,18,0.56);
      box-shadow: 0 18px 46px rgba(0,0,0,0.3);
    }
    .spinner {
      width: 58px;
      height: 58px;
      border: 7px solid rgba(226,232,240,0.24);
      border-top-color: #38bdf8;
      border-radius: 50%;
      animation: spin 1s linear infinite;
    }
    .spinner[hidden] {
      display: none;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    .title {
      font-size: 34px;
      line-height: 1.1;
      font-weight: 900;
      letter-spacing: 0;
    }
    .status {
      color: rgba(248,250,252,0.82);
      font-size: 18px;
      font-weight: 750;
      line-height: 1.35;
    }
    .bottom {
      position: fixed;
      left: 18px;
      right: 18px;
      bottom: 16px;
      z-index: 6;
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 10px;
      pointer-events: auto;
    }
    button {
      min-height: 60px;
      border: 0;
      border-radius: 8px;
      color: #fff;
      font: 850 17px Inter, Roboto, Arial, sans-serif;
      background: rgba(51,65,85,0.92);
      box-shadow: 0 10px 24px rgba(0,0,0,0.3);
    }
    button.primary {
      background: rgba(14,165,233,0.94);
    }
    button.save {
      background: rgba(79,70,229,0.94);
    }
    button.audio {
      background: rgba(22,163,74,0.94);
    }
    button.audio.off {
      background: rgba(71,85,105,0.92);
    }
    button.talk {
      background: rgba(15,118,110,0.94);
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }
    button.talk.pending {
      background: rgba(161,98,7,0.94);
    }
    button.talk.active {
      background: rgba(22,163,74,0.94);
    }
    .talk-ring {
      display: none;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      border: 3px solid rgba(255,255,255,0.38);
      border-top-color: rgba(255,255,255,0.95);
      animation: talkSpin 0.75s linear infinite;
      flex: 0 0 auto;
    }
    .talk.pending .talk-ring {
      display: inline-block;
    }
    .talk-copy {
      display: grid;
      gap: 1px;
      line-height: 1.04;
    }
    .talk-main {
      font-size: 16px;
      font-weight: 900;
    }
    .talk-sub {
      font-size: 11px;
      font-weight: 800;
      opacity: 0.82;
    }
    @keyframes talkSpin {
      to { transform: rotate(360deg); }
    }
    button:disabled {
      opacity: 0.62;
    }
    button:active {
      opacity: 0.78;
    }
    .caption {
      position: fixed;
      left: 20px;
      top: 16px;
      z-index: 5;
      max-width: calc(100vw - 40px);
      padding: 10px 13px;
      border-radius: 8px;
      background: rgba(3,7,18,0.64);
      color: rgba(248,250,252,0.92);
      font-size: 17px;
      font-weight: 850;
      box-shadow: 0 8px 18px rgba(0,0,0,0.28);
    }
    .empty .spinner {
      display: none;
    }
    /* Portrait phones: the 6 controls don't fit one row, so wrap to 3x2 and
       give the overlay room to clear the taller control bar. */
    @media (max-aspect-ratio: 1 / 1) {
      .bottom {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .overlay {
        padding-bottom: 168px;
      }
    }
  </style>
</head>
<body>
  <main id="stage" class="stage">
    <img class="backdrop-fill" src="${escapeHtml(snapshotUrl)}" width="1280" height="800" alt="">
    <img class="snapshot" src="${escapeHtml(snapshotUrl)}" width="1280" height="800" alt="">
    <video id="video" playsinline autoplay></video>
    <div class="shade"></div>
    <div class="caption">${escapeHtml(camera.label)} Live</div>
    <section id="overlay" class="overlay">
      <div id="panel" class="panel">
        <div id="spinner" class="spinner"></div>
        <div class="title">${escapeHtml(camera.label)}</div>
        <div id="status" class="status">Waking camera and waiting for video</div>
      </div>
    </section>
    <nav class="bottom" aria-label="Live camera controls">
      <button id="back" type="button">Cameras</button>
      <button id="restart" class="primary" type="button">Restart</button>
      <button id="snapshot" type="button">Snapshot</button>
      <button id="clips" class="save" type="button">Clips</button>
      <button id="audio" class="audio" type="button">Audio On</button>
      <button id="talk" class="talk" type="button" disabled>
        <span class="talk-ring" aria-hidden="true"></span>
        <span class="talk-copy"><span class="talk-main">Talk On</span></span>
      </button>
    </nav>
  </main>
  <script src="/api/blink_liveview_proxy/static/mpegts.min.js?v=20260524-1539"></script>
  <script>
    if (window.mpegts && mpegts.LoggingControl) {
      mpegts.LoggingControl.applyConfig({
        enableAll: false,
        enableVerbose: false,
        enableDebug: false,
        enableInfo: false,
        enableWarn: true,
        enableError: true
      });
    }

    const slug = ${jsValue(camera.slug)};
    let accessToken = ${jsValue(token)};
    const pttSupported = ${camera.pttSupported === false ? 'false' : 'true'};
    const streamSeconds = 60;
    const video = document.getElementById('video');
    const overlay = document.getElementById('overlay');
    const panel = document.getElementById('panel');
    const spinner = document.getElementById('spinner');
    const statusText = document.getElementById('status');
    const restart = document.getElementById('restart');
    const snapshot = document.getElementById('snapshot');
    const back = document.getElementById('back');
    const clips = document.getElementById('clips');
    const audio = document.getElementById('audio');
    const talk = document.getElementById('talk');
    const sessionId = window.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : Date.now() + '-' + Math.random().toString(36).slice(2);
    let player = null;
    let endTimer = null;
    // Bumped by every stop, so an HLS warm-up that finishes after Restart or
    // Back does not start a stream nobody is watching.
    let playerGeneration = 0;
    let hasVisibleFrame = false;
    let audioOn = true;
    let talkWs = null;
    let talkStream = null;
    let talkContext = null;
    let talkSource = null;
    let talkProcessor = null;
    let talkMute = null;
    let talkActive = false;
    let talkStarting = false;
    let talkRecoveryTimer = null;

    function refreshFrameoAudioHardware() {
      if (typeof fully === 'undefined' || typeof fully.runCommand !== 'function') return;
      try {
        fully.runCommand("/system/xbin/su 0 sh -c 'echo host > /sys/devices/platform/ff2c0000.syscon/ff2c0000.syscon:usb2-phy@100/otg_mode; tinymix -D 0 0 SPK; tinymix -D 1 1 1; tinymix -D 1 2 16; tinymix -D 1 3 1; tinymix -D 1 4 1'");
      } catch (error) {}
    }

    function syncAudioButton() {
      refreshFrameoAudioHardware();
      video.muted = !audioOn;
      video.volume = audioOn ? 1 : 0;
      audio.textContent = audioOn ? 'Audio On' : 'Audio Off';
      audio.classList.toggle('off', !audioOn);
    }

    // Home Assistant rotates camera access tokens on a timer, and the proxy's
    // browser tokens carry their own TTL, so the token baked into this page
    // dies while the page stays open. Every start asks the panel for a live
    // one. Without this, Restart replayed the dead token and every retry came
    // back 403 with no way out but a reload.
    async function refreshAccessToken() {
      try {
        const response = await fetch('/live/' + encodeURIComponent(slug) + '/token', {
          headers: { accept: 'application/json' },
          cache: 'no-store'
        });
        if (!response.ok) return false;
        const payload = await response.json();
        const token = String((payload && payload.token) || '');
        if (!token) return false;
        accessToken = token;
        return true;
      } catch (error) {
        return false;
      }
    }

    function streamUrl() {
      const token = encodeURIComponent(accessToken || '');
      const session = encodeURIComponent(sessionId);
      return '/api/blink_liveview_proxy/cameras/' + encodeURIComponent(slug) +
        '/mpegts?token=' + token +
        '&seconds=' + streamSeconds +
        '&force=1&session=' + session +
        '&cache=' + Date.now();
    }

    // Same query as the MPEG-TS stream. warm=1 marks the warm-up request, which
    // the integration logs apart from the one the video element makes.
    function hlsUrl(warm) {
      const token = encodeURIComponent(accessToken || '');
      const session = encodeURIComponent(sessionId);
      return '/api/blink_liveview_proxy/cameras/' + encodeURIComponent(slug) +
        '/hls/index.m3u8?token=' + token +
        '&seconds=' + streamSeconds +
        '&force=1&session=' + session +
        '&cache=' + Date.now() +
        (warm ? '&warm=1' : '');
    }

    // iPhone and iPad Safari (and the Home Assistant app's web view) have no
    // Media Source Extensions, so mpegts.js cannot run there (E-WP-002). They
    // play HLS natively, and the proxy serves an HLS rendition of the same
    // stream; this mirrors the integration's own player. The warm-up request
    // blocks until the camera is streaming, so the video element's playlist
    // request gets an immediate answer: Safari gives up on a slow first
    // playlist (blink-live-view-proxy #91).
    async function startNativeHls() {
      const generation = playerGeneration;
      setLoading('Waking camera and waiting for video');
      let warmStatus = 0;
      try {
        const response = await fetch(hlsUrl(true), { cache: 'no-store', credentials: 'same-origin' });
        warmStatus = response.status;
      } catch (error) {
        // No answer at all: let the video element try and report what it sees.
      }
      if (generation !== playerGeneration) return;
      if (warmStatus >= 400) {
        setEnded('Live view could not start. E-WP-003 HTTP ' + warmStatus + '.');
        return;
      }

      video.onplaying = () => {
        statusText.textContent = 'Receiving video';
        setTimeout(revealVideoIfReady, 250);
      };
      video.onloadeddata = revealVideoIfReady;
      video.oncanplay = revealVideoIfReady;
      video.ontimeupdate = revealVideoIfReady;
      video.onended = () => {
        stopPlayer();
        setEnded('Live view ended.');
      };
      video.onerror = () => {
        // MediaError codes: 1 aborted, 2 network, 3 decode, 4 not supported.
        const code = video.error ? video.error.code : 0;
        stopPlayer();
        setEnded('Live view ended or the camera stopped sending video. E-WP-004' +
          (code ? ' media error ' + code : '') + '.');
      };

      video.src = hlsUrl(false);
      video.load();
      syncAudioButton();
      endTimer = setTimeout(() => {
        stopPlayer();
        setEnded(streamSeconds + ' second live view finished.');
      }, (streamSeconds + 5) * 1000);

      try {
        await video.play();
      } catch (error) {
        if (generation === playerGeneration) {
          statusText.textContent = 'Tap Restart to start live view. Browser may require a tap for audio.';
        }
      }
    }

    function pttUrl() {
      const token = encodeURIComponent(accessToken || '');
      const session = encodeURIComponent(sessionId);
      const path = '/api/blink_liveview_proxy/cameras/' + encodeURIComponent(slug) +
        '/ptt?token=' + token + '&session=' + session;
      const url = new URL(path, window.location.origin);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      return url.href;
    }

    function pcm16Buffer(floatData) {
      const pcm = new Int16Array(floatData.length);
      for (let index = 0; index < floatData.length; index += 1) {
        const sample = Math.max(-1, Math.min(1, floatData[index]));
        pcm[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      }
      return pcm.buffer;
    }

    function escapeButtonText(value) {
      return String(value || '').replace(/[&<>"]/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;'
      }[character]));
    }

    function setTalkButton(state, label, subLabel = '') {
      talk.classList.toggle('pending', state === 'pending');
      talk.classList.toggle('active', state === 'listening');
      talk.innerHTML = '<span class="talk-ring" aria-hidden="true"></span>' +
        '<span class="talk-copy"><span class="talk-main">' + escapeButtonText(label) + '</span>' +
        (subLabel ? '<span class="talk-sub">' + escapeButtonText(subLabel) + '</span>' : '') +
        '</span>';
    }

    function handleTalkStatus(data) {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'started') {
        if (talkActive) setTalkButton('pending', 'Warming up');
      } else if (data.type === 'listening') {
        if (talkActive) setTalkButton('listening', 'Listening', 'press to stop');
      } else if (data.type === 'stopped') {
        if (!talkActive) setTalkButton('idle', 'Talk On');
      } else if (data.type === 'error' && data.message) {
        statusText.textContent = data.message;
        setTalkButton('idle', 'Talk On');
      }
    }

    function connectTalkSocket() {
      return new Promise((resolve, reject) => {
        const socket = new WebSocket(pttUrl());
        socket.binaryType = 'arraybuffer';
        const timeout = setTimeout(() => {
          socket.close();
          reject(new Error('Push-to-talk connection timed out'));
        }, 5000);
        socket.addEventListener('open', () => {
          clearTimeout(timeout);
          resolve(socket);
        }, { once: true });
        socket.addEventListener('error', () => {
          clearTimeout(timeout);
          reject(new Error('Push-to-talk connection failed'));
        }, { once: true });
        socket.addEventListener('message', event => {
          try {
            handleTalkStatus(JSON.parse(event.data));
          } catch (error) {}
        });
      });
    }

    async function startTalk(event) {
      if (event) event.preventDefault();
      if (!pttSupported || talkActive || talkStarting || !video.classList.contains('ready')) return;

      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!window.isSecureContext) {
        statusText.textContent = 'Talk needs HTTPS or a trusted browser origin.';
        overlay.classList.remove('hidden');
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AudioContextClass) {
        statusText.textContent = 'Microphone is not available in this browser.';
        overlay.classList.remove('hidden');
        return;
      }

      talkStarting = true;
      talkActive = true;
      setTalkButton('pending', 'Connecting');
      refreshFrameoAudioHardware();
      let talkStep = 'microphone permission';

      try {
        talkStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          },
          video: false
        });
        talkStep = 'audio context';
        talkContext = new AudioContextClass();
        await talkContext.resume();
        talkStep = 'talk bridge';
        talkWs = await connectTalkSocket();
        talkWs.send(JSON.stringify({
          type: 'start',
          sampleRate: Math.round(talkContext.sampleRate)
        }));

        talkStep = 'audio graph';
        talkSource = talkContext.createMediaStreamSource(talkStream);
        talkProcessor = talkContext.createScriptProcessor(4096, 1, 1);
        talkMute = talkContext.createGain();
        talkMute.gain.value = 0;
        talkProcessor.onaudioprocess = audioEvent => {
          if (!talkWs || talkWs.readyState !== WebSocket.OPEN || !talkActive) return;
          if (talkWs.bufferedAmount > 256 * 1024) return;
          talkWs.send(pcm16Buffer(audioEvent.inputBuffer.getChannelData(0)));
        };
        talkSource.connect(talkProcessor);
        talkProcessor.connect(talkMute);
        talkMute.connect(talkContext.destination);
        talkStarting = false;
      } catch (error) {
        talkStarting = false;
        const detail = error && (error.name || error.message) ? ' (' + (error.name || error.message) + ')' : '';
        statusText.textContent = 'Could not start ' + talkStep + detail + '.';
        overlay.classList.remove('hidden');
        await stopTalk();
      }
    }

    function scheduleTalkPlaybackRecovery() {
      if (talkRecoveryTimer) clearTimeout(talkRecoveryTimer);
      const startTime = video.currentTime || 0;
      talkRecoveryTimer = setTimeout(() => {
        talkRecoveryTimer = null;
        if (!player || !video.classList.contains('ready')) return;
        const laterTime = video.currentTime || 0;
        if (video.paused) {
          video.play().catch(() => {});
          return;
        }
        if (Math.abs(laterTime - startTime) < 0.05) {
          statusText.textContent = 'Recovering live view after talk';
          startPlayer();
        }
      }, 1800);
    }

    async function stopTalk(event, options = {}) {
      if (event) event.preventDefault();
      const wasActive = talkActive;
      talkStarting = false;
      talkActive = false;
      setTalkButton('idle', 'Talk On');

      if (talkProcessor) {
        talkProcessor.onaudioprocess = null;
        try { talkProcessor.disconnect(); } catch (error) {}
        talkProcessor = null;
      }
      if (talkSource) {
        try { talkSource.disconnect(); } catch (error) {}
        talkSource = null;
      }
      if (talkMute) {
        try { talkMute.disconnect(); } catch (error) {}
        talkMute = null;
      }
      if (talkStream) {
        for (const track of talkStream.getTracks()) track.stop();
        talkStream = null;
      }
      if (talkWs) {
        if (talkWs.readyState === WebSocket.OPEN && wasActive) {
          try { talkWs.send(JSON.stringify({ type: 'stop' })); } catch (error) {}
        }
        talkWs.close();
        talkWs = null;
      }
      if (talkContext) {
        try { await talkContext.close(); } catch (error) {}
        talkContext = null;
      }
      if (wasActive && options.recover !== false) {
        scheduleTalkPlaybackRecovery();
      }
    }

    function setLoading(message) {
      overlay.classList.remove('hidden');
      panel.classList.remove('empty');
      spinner.hidden = false;
      video.classList.remove('ready');
      hasVisibleFrame = false;
      statusText.textContent = message;
    }

    function setEnded(message) {
      overlay.classList.remove('hidden');
      panel.classList.add('empty');
      spinner.hidden = true;
      video.classList.remove('ready');
      hasVisibleFrame = false;
      statusText.textContent = message;
    }

    function revealVideoIfReady() {
      if (hasVisibleFrame || !video.videoWidth || !video.videoHeight) return;
      hasVisibleFrame = true;
      video.classList.add('ready');
      overlay.classList.add('hidden');
      talk.disabled = !pttSupported;
      setTalkButton('idle', 'Talk On');
    }

    function stopPlayer() {
      playerGeneration += 1;
      stopTalk(null, { recover: false });
      if (talkRecoveryTimer) {
        clearTimeout(talkRecoveryTimer);
        talkRecoveryTimer = null;
      }
      if (endTimer) {
        clearTimeout(endTimer);
        endTimer = null;
      }
      video.onplaying = null;
      video.onended = null;
      video.onerror = null;
      video.onloadeddata = null;
      video.oncanplay = null;
      video.ontimeupdate = null;
      video.classList.remove('ready');
      hasVisibleFrame = false;
      if (player) {
        try { player.pause(); } catch (error) {}
        try { player.unload(); } catch (error) {}
        try { player.detachMediaElement(); } catch (error) {}
        try { player.destroy(); } catch (error) {}
        player = null;
      }
      video.removeAttribute('src');
      try { video.load(); } catch (error) {}
    }

    async function startPlayer() {
      stopPlayer();
      setLoading('Waking camera and waiting for video');

      const refreshed = await refreshAccessToken();
      if (!refreshed && !accessToken) {
        setEnded('Live token unavailable');
        return;
      }

      refreshFrameoAudioHardware();

      const canMse = !!(window.mpegts && mpegts.getFeatureList().mseLivePlayback);
      if (!canMse && video.canPlayType('application/vnd.apple.mpegurl') !== '') {
        await startNativeHls();
        return;
      }

      if (!window.mpegts) {
        setEnded('Live player library did not load. E-WP-001');
        return;
      }

      const features = mpegts.getFeatureList();
      if (!features.mseLivePlayback) {
        setEnded('This browser cannot play the direct MPEG-TS stream. E-WP-002 MSE: ' +
          (features.msePlayback ? 'yes' : 'no') + ', stream: ' +
          (features.networkStreamIO ? 'yes' : 'no') + '.');
        return;
      }

      player = mpegts.createPlayer({
        type: 'mpegts',
        isLive: true,
        url: streamUrl()
      }, {
        enableWorker: false,
        enableStashBuffer: false,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 8,
        autoCleanupMinBackwardDuration: 3,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMaxLatency: 3,
        liveBufferLatencyMinRemain: 1,
        stashInitialSize: 96 * 1024
      });

      player.on(mpegts.Events.ERROR, () => {
        stopPlayer();
        setEnded('Live view ended or the camera stopped sending video.');
      });

      video.onplaying = () => {
        refreshFrameoAudioHardware();
        setTimeout(refreshFrameoAudioHardware, 1500);
        statusText.textContent = 'Receiving video';
        setTimeout(revealVideoIfReady, 250);
      };

      video.onloadeddata = revealVideoIfReady;
      video.oncanplay = revealVideoIfReady;
      video.ontimeupdate = revealVideoIfReady;

      video.onended = () => {
        stopPlayer();
        setEnded('Live view ended.');
      };

      player.attachMediaElement(video);
      player.load();
      syncAudioButton();
      setTimeout(refreshFrameoAudioHardware, 3000);

      try {
        await video.play();
      } catch (error) {
        statusText.textContent = 'Tap Restart to start live view. Browser may require a tap for audio.';
      }

      endTimer = setTimeout(() => {
        stopPlayer();
        setEnded(streamSeconds + ' second live view finished.');
      }, (streamSeconds + 5) * 1000);
    }

    back.addEventListener('pointerup', event => {
      event.preventDefault();
      window.location.href = (window.IB || '') + '/cameras';
    });

    restart.addEventListener('pointerup', event => {
      event.preventDefault();
      startPlayer();
    });

    snapshot.addEventListener('pointerup', async event => {
      event.preventDefault();
      statusText.textContent = 'Refreshing snapshot';
      overlay.classList.remove('hidden');
      try {
        await fetch('/camera/' + encodeURIComponent(slug) + '/snapshot-refresh', { method: 'POST' });
        window.location.reload();
      } catch (error) {
        setEnded('Snapshot refresh failed.');
      }
    });

    clips.addEventListener('pointerup', event => {
      event.preventDefault();
      window.location.href = (window.IB || '') + '/clips/' + encodeURIComponent(slug);
    });

    audio.addEventListener('pointerup', async event => {
      event.preventDefault();
      audioOn = !audioOn;
      syncAudioButton();
      try {
        await video.play();
      } catch (error) {}
    });

    talk.addEventListener('pointerup', event => {
      event.preventDefault();
      if (talkActive || talkStarting) {
        stopTalk();
      } else {
        startTalk();
      }
    });
    window.addEventListener('blur', stopTalk);

    window.addEventListener('beforeunload', stopPlayer);
    syncAudioButton();
    startPlayer();
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

function micTestHtml(ib = '') {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <title>Panel Admin</title>
  ${ingressHeadScript(ib)}
  <style>
    html, body {
      margin: 0;
      min-height: 100%;
      background: #071017;
      color: #f8fafc;
      font-family: Inter, Roboto, Arial, sans-serif;
    }
    main {
      width: min(1180px, calc(100vw - 32px));
      margin: 0 auto;
      padding: 20px 16px 40px;
    }
    .page-header {
      display: flex;
      align-items: center;
      margin-bottom: 20px;
    }
    .page-header button {
      margin-right: 16px;
      margin-bottom: 0;
    }
    .layout {
      display: grid;
      grid-template-columns: minmax(0, 1.05fr) minmax(360px, 0.95fr);
      align-items: start;
    }
    .layout > * + * {
      margin-left: 16px;
    }
    .settings-layout {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      align-items: start;
    }
    .settings-layout > * + * {
      margin-left: 16px;
    }
    .panel {
      min-width: 0;
    }
    .panel > * {
      margin-bottom: 12px;
    }
    h1 {
      margin: 0;
      font-size: 30px;
      letter-spacing: 0;
    }
    h2 {
      font-size: 15px;
      font-weight: 800;
      color: rgba(248,250,252,0.55);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin: 0 0 8px;
    }
    .row {
      padding: 16px;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 8px;
      background: #0f1d29;
      margin-bottom: 12px;
    }
    .label {
      color: rgba(248,250,252,0.66);
      font-size: 13px;
      font-weight: 800;
      text-transform: uppercase;
      margin-bottom: 8px;
    }
    .value {
      overflow-wrap: anywhere;
      font-size: 17px;
      font-weight: 800;
    }
    .mini-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .mini-grid > * + * {
      margin-left: 12px;
    }
    .field-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-items: end;
      margin-top: 10px;
    }
    .field-row > * + * {
      margin-left: 10px;
    }
    .field-row.three {
      grid-template-columns: 1fr 1fr 1fr;
    }
    .field {
      margin-bottom: 2px;
    }
    .field-label {
      font-size: 12px;
      font-weight: 800;
      color: rgba(248,250,252,0.5);
      text-transform: uppercase;
      margin-bottom: 6px;
    }
    .checkbox-row {
      display: flex;
      align-items: center;
      padding: 8px 0;
    }
    .checkbox-row input[type=checkbox] {
      width: 22px;
      height: 22px;
      margin: 0;
      margin-right: 10px;
      accent-color: #0284c7;
      flex-shrink: 0;
    }
    .checkbox-label {
      font-size: 15px;
      font-weight: 700;
    }
    .status-line {
      font-size: 13px;
      color: rgba(248,250,252,0.5);
      min-height: 18px;
    }
    button {
      display: inline-block;
      border: 0;
      border-radius: 8px;
      background: #0284c7;
      color: #fff;
      font-size: 15px;
      font-weight: 900;
      padding: 13px 20px;
      margin: 0;
      cursor: pointer;
    }
    button.back {
      background: rgba(255,255,255,0.08);
    }
    button.save {
      background: #0f766e;
    }
    button.apply {
      background: #7c3aed;
    }
    .button-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      margin-top: 12px;
      margin-bottom: 4px;
    }
    .button-row button {
      margin-right: 10px;
      margin-bottom: 10px;
    }
    #start {
      background: #16a34a;
    }
    #stop {
      background: #475569;
    }
    select, input[type=number], input[type=text] {
      display: block;
      width: 100%;
      box-sizing: border-box;
      border: 1px solid rgba(255,255,255,0.15);
      border-radius: 8px;
      background: #0f1d29;
      color: #f8fafc;
      font-size: 16px;
      font-weight: 700;
      padding: 12px 12px;
      margin: 0;
    }
    .meter-shell {
      padding: 14px;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 8px;
      background: #0f1d29;
      margin-bottom: 12px;
    }
    .meter-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
      color: rgba(248,250,252,0.72);
      font-size: 13px;
      font-weight: 850;
      text-transform: uppercase;
    }
    .meter {
      position: relative;
      height: 34px;
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid rgba(255,255,255,0.14);
      background:
        repeating-linear-gradient(90deg, rgba(255,255,255,0.16) 0 1px, transparent 1px 10%),
        linear-gradient(90deg, rgba(34,197,94,0.16), rgba(234,179,8,0.16) 62%, rgba(239,68,68,0.18));
    }
    #bar {
      width: 0%;
      height: 100%;
      background: linear-gradient(90deg, #22c55e, #eab308 68%, #ef4444);
      transition: width 0.08s linear;
    }
    pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      margin: 0;
      font: 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: rgba(248,250,252,0.78);
    }
    details {
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 8px;
      background: #0f1d29;
      overflow: hidden;
    }
    summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      min-height: 48px;
      padding: 0 14px;
      cursor: pointer;
      list-style: none;
      color: rgba(248,250,252,0.66);
      font-size: 13px;
      font-weight: 850;
      text-transform: uppercase;
    }
    summary::-webkit-details-marker {
      display: none;
    }
    summary::after {
      content: '+';
      color: rgba(248,250,252,0.88);
      font-size: 20px;
      line-height: 1;
    }
    details[open] summary::after {
      content: '-';
    }
    .summary-meta {
      margin-left: auto;
      color: rgba(248,250,252,0.48);
      font-size: 12px;
      text-transform: none;
    }
    details pre {
      padding: 0 14px 14px;
      max-height: 280px;
      overflow: auto;
    }
    @media (max-width: 860px) {
      .layout,
      .settings-layout,
      .mini-grid,
      .field-row,
      .field-row.three {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <datalist id="entityChoices"></datalist>
  <main>
    <div class="page-header">
      <button class="back" type="button" onclick="history.length > 1 ? history.back() : (window.location.href = (window.IB || '') + '/')">&#8592; Back</button>
      <h1>Panel Admin</h1>
    </div>

    <div>
      <h2>Microphone Test</h2>
    </div>
    <div class="button-row">
      <button id="start" type="button">Start Mic Test</button>
      <button id="stop" type="button">Stop</button>
      <button id="readOsDevices" type="button">Read OS Devices</button>
      <button id="resetAudio" type="button">Reset USB Audio</button>
      <button id="unlockLabels" type="button">Unlock Names</button>
      <button id="refreshDevices" type="button">Refresh</button>
    </div>
    <div class="layout">
      <section class="panel">
        <div class="row"><div class="label">Status</div><div id="status" class="value">Ready</div></div>
        <div class="row"><div class="label">Microphone</div><select id="micSelect"><option value="">Browser default (Android default input)</option></select></div>
        <div class="meter-shell">
          <div class="meter-label"><span>Input level</span><span id="meterValue">0%</span></div>
          <div class="meter"><div id="bar"></div></div>
        </div>
      </section>
      <section class="panel">
        <div class="mini-grid">
          <div class="row"><div class="label">Secure context</div><div id="secure" class="value"></div></div>
          <div class="row"><div class="label">Media APIs</div><div id="apis" class="value"></div></div>
        </div>
        <div class="row"><div class="label">Active input</div><pre id="activeInput">None yet</pre></div>
        <details id="osDetails">
          <summary><span>OS audio devices</span><span id="osUpdated" class="summary-meta">Not checked yet</span></summary>
          <pre id="osDevices">Not checked yet</pre>
        </details>
      </section>
    </div>

    <div>
      <h2>Panel Settings</h2>
    </div>
    <div class="settings-layout">
      <section class="panel">
        <div class="row">
          <div class="label">Screen Dim</div>
          <div class="field-row three">
            <div class="field">
              <div class="field-label">Idle (seconds)</div>
              <input type="number" id="dimIdle" min="10" max="3600" step="5" value="30">
            </div>
            <div class="field">
              <div class="field-label">Dim level (0–255)</div>
              <input type="number" id="dimLevel" min="0" max="255" step="1" value="2">
            </div>
            <div class="field">
              <div class="field-label">Normal level (0–255)</div>
              <input type="number" id="brightLevel" min="0" max="255" step="1" value="26">
            </div>
          </div>
          <div class="button-row">
            <button class="apply" type="button" id="applyDim">Apply &amp; Restart Daemon</button>
          </div>
          <div class="status-line" id="dimStatus"></div>
        </div>
      </section>

      <section class="panel">
        <div class="row">
          <div class="label">Auto App Switch</div>
          <div class="checkbox-row">
            <input type="checkbox" id="autoSwitchEnabled">
            <label class="checkbox-label" for="autoSwitchEnabled">Switch app after idle</label>
          </div>
          <div class="field-row">
            <div class="field">
              <div class="field-label">App</div>
              <select id="autoSwitchApp">
                <option value="net.frameo.frame">Frameo</option>
                <option value="com.android.launcher3">Launcher</option>
                <option value="__custom__">Custom package…</option>
              </select>
            </div>
            <div class="field">
              <div class="field-label">After (minutes)</div>
              <input type="number" id="autoSwitchMinutes" min="1" max="120" step="1" value="5">
            </div>
          </div>
          <div class="field" id="customAppField" style="display:none">
            <div class="field-label">Package name</div>
            <input type="text" id="autoSwitchCustomApp" placeholder="com.example.app">
          </div>
          <div class="button-row">
            <button class="save" type="button" id="saveSwitch">Save</button>
          </div>
          <div class="status-line" id="switchStatus"></div>
        </div>
      </section>
    </div>
  </main>
  <script>
    const secure = document.getElementById('secure');
    const apis = document.getElementById('apis');
    const statusText = document.getElementById('status');
    const activeInput = document.getElementById('activeInput');
    const osDevices = document.getElementById('osDevices');
    const osUpdated = document.getElementById('osUpdated');
    const micSelect = document.getElementById('micSelect');
    const bar = document.getElementById('bar');
    const meterValue = document.getElementById('meterValue');
    let stream = null;
    let context = null;
    let analyser = null;
    let raf = null;
    let lastLevel = 0;
    let osInputNames = [];
    let micRestartTimer = null;
    let audioWatchdogTimer = null;

    function setStatus(text) {
      statusText.textContent = text;
    }

    function wait(ms) {
      return new Promise(resolve => setTimeout(resolve, ms));
    }

    function refreshFrameoAudioHardware() {
      if (typeof window.refreshFrameoAudioHardware === 'function') {
        window.refreshFrameoAudioHardware();
        return true;
      }
      if (typeof fully === 'undefined' || typeof fully.runCommand !== 'function') return false;
      try {
        fully.runCommand("/system/xbin/su 0 sh -c 'echo host > /sys/devices/platform/ff2c0000.syscon/ff2c0000.syscon:usb2-phy@100/otg_mode; tinymix -D 0 0 SPK; tinymix -D 1 1 1; tinymix -D 1 2 16; tinymix -D 1 3 1; tinymix -D 1 4 1'");
        return true;
      } catch (error) {
        return false;
      }
    }

    function scheduleMicRecycle() {
      if (micRestartTimer) clearTimeout(micRestartTimer);
      if (!stream) return;
      micRestartTimer = setTimeout(async () => {
        if (!stream) return;
        setStatus('Refreshing long-running microphone session');
        await start({ quiet: true });
      }, 20 * 60 * 1000);
    }

    function updateOsTimestamp(prefix = 'Updated') {
      osUpdated.textContent = prefix + ' ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    }

    function apiSummary() {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      return [
        'mediaDevices: ' + Boolean(navigator.mediaDevices),
        'getUserMedia: ' + Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
        'AudioContext: ' + Boolean(AudioContextClass)
      ].join(' | ');
    }

    function shortId(value) {
      if (!value) return '(empty)';
      if (value === 'default' || value === 'communications') return value;
      return value.length > 18 ? value.slice(0, 8) + '...' + value.slice(-6) : value;
    }

    function deviceName(device, index) {
      if (device.label) return device.label;
      if (device.deviceId === 'default') return 'Browser default input';
      if (device.deviceId === 'communications') return 'Browser communications input';
      return osInputNames[index] || ('Browser input ' + (index + 1));
    }

    function shellQuote(value) {
      return "'" + String(value).replace(/'/g, "'\\\\''") + "'";
    }

    function fullyScratchPath(filename) {
      try {
        if (typeof fully !== 'undefined' && typeof fully.getInternalAppSpecificStoragePath === 'function') {
          const base = fully.getInternalAppSpecificStoragePath();
          if (base) return base.replace(/\\/+$/, '') + '/' + filename;
        }
      } catch (error) {}
      return '/sdcard/Download/' + filename;
    }

    function parseOsInputNames(cardsText) {
      const lines = String(cardsText || '').split('\\n');
      const names = [];
      for (let index = 0; index < lines.length; index++) {
        const match = lines[index].match(/^\\s*(\\d+)\\s+\\[([^\\]]+)\\]:\\s*([^\\n]+)$/);
        if (!match) continue;
        const card = match[1];
        const shortName = match[2].trim();
        const typeAndName = match[3].trim().replace(/\\s+-\\s+/, ' - ');
        const detail = (lines[index + 1] || '').trim();
        const friendly = detail || typeAndName || shortName;
        names.push('OS card ' + card + ': ' + friendly);
      }
      return names;
    }

    async function readOsAudioDevices() {
      if (typeof fully === 'undefined' || typeof fully.runSuCommand !== 'function' || typeof fully.readFile !== 'function') {
        osDevices.textContent = 'Fully runSuCommand/readFile bridge is unavailable in this browser.';
        return;
      }
      refreshFrameoAudioHardware();
      const cardsPath = fullyScratchPath('frameo-asound-cards.txt');
      const devicesPath = fullyScratchPath('frameo-asound-devices.txt');
      const mixerPath = fullyScratchPath('frameo-audio-mixer.txt');
      const flingerPath = fullyScratchPath('frameo-audio-flinger.txt');
      const command = [
        'cat /proc/asound/cards > ' + shellQuote(cardsPath) + ' 2>&1',
        'cat /proc/asound/devices > ' + shellQuote(devicesPath) + ' 2>&1',
        '(tinymix -D 0; echo; tinymix -D 1) > ' + shellQuote(mixerPath) + ' 2>&1',
        'dumpsys media.audio_flinger | grep -Ei "Input thread|Frames read|Signal power|Input device|Standby:" | head -80 > ' + shellQuote(flingerPath) + ' 2>&1'
      ].join('; ');
      try {
        osDevices.textContent = 'Reading Android audio devices...';
        updateOsTimestamp('Reading');
        fully.runSuCommand('sh -c ' + shellQuote(command));
        await new Promise(resolve => setTimeout(resolve, 900));
        const cards = fully.readFile(cardsPath) || '';
        const devices = fully.readFile(devicesPath) || '';
        const mixer = fully.readFile(mixerPath) || '';
        const flinger = fully.readFile(flingerPath) || '';
        osInputNames = parseOsInputNames(cards);
        osDevices.textContent = [
          '/proc/asound/cards',
          cards.trim() || '(empty)',
          '',
          '/proc/asound/devices',
          devices.trim() || '(empty)',
          '',
          'tinymix',
          mixer.trim() || '(empty)',
          '',
          'audio_flinger',
          flinger.trim() || '(empty)'
        ].join('\\n');
        updateOsTimestamp();
        await listDevices();
      } catch (error) {
        osDevices.textContent = 'OS audio poll failed: ' + (error.message || String(error));
        updateOsTimestamp('Failed');
      }
    }

    async function listDevices() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        setStatus('enumerateDevices unavailable');
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();

        const inputs = devices.filter(device => device.kind === 'audioinput');
        const previousId = micSelect.value;
        while (micSelect.options.length > 1) micSelect.remove(1);
        let physicalIndex = 0;
        inputs.forEach((input, index) => {
          const option = document.createElement('option');
          const alias = input.deviceId === 'default' || input.deviceId === 'communications';
          option.value = input.deviceId;
          option.textContent = deviceName(input, alias ? index : physicalIndex) + ' [' + shortId(input.deviceId) + ']';
          micSelect.appendChild(option);
          if (!alias) physicalIndex += 1;
        });
        if ([...micSelect.options].some(option => option.value === previousId)) {
          micSelect.value = previousId;
        }
      } catch (error) {
        setStatus('Device refresh failed: ' + (error.name || 'Error') + (error.message ? ' - ' + error.message : ''));
      }
    }

    async function unlockLabels() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatus('Required microphone APIs are unavailable.');
        return;
      }
      let probe = null;
      try {
        refreshFrameoAudioHardware();
        setStatus('Opening mic briefly so the browser can expose device names');
        await wait(350);
        probe = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        await listDevices();
        const labelsVisible = [...micSelect.options].some(option => option.value && !option.textContent.includes('name not exposed'));
        setStatus(labelsVisible
          ? 'Device names refreshed'
          : 'Mic permission works, but this browser is still hiding device names');
      } catch (error) {
        setStatus('Could not unlock device names: ' + (error.name || 'Error') + (error.message ? ' - ' + error.message : ''));
      } finally {
        if (probe) {
          for (const track of probe.getTracks()) track.stop();
        }
      }
    }

    function tick() {
      if (!analyser) return;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const value of data) {
        peak = Math.max(peak, Math.abs(value - 128));
      }
      lastLevel = Math.min(100, Math.round((peak / 128) * 100));
      bar.style.width = lastLevel + '%';
      meterValue.textContent = lastLevel + '%';
      raf = requestAnimationFrame(tick);
    }

    async function start(options = {}) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!window.isSecureContext) {
        setStatus('Not a secure context. Open this page over trusted HTTPS.');
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AudioContextClass) {
        setStatus('Required microphone APIs are unavailable.');
        return;
      }
      try {
        if (stream || context || analyser) await stop({ quiet: true });
        refreshFrameoAudioHardware();
        await wait(500);
        setStatus('Opening selected microphone');
        const audio = {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        };
        if (micSelect.value) audio.deviceId = { exact: micSelect.value };
        stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
        await listDevices();
        const [track] = stream.getAudioTracks();
        const settings = track && track.getSettings ? track.getSettings() : {};
        activeInput.textContent = [
          'track label: ' + ((track && track.label) || '(no label)'),
          'settings deviceId: ' + shortId(settings.deviceId),
          'sampleRate: ' + (settings.sampleRate || '(unknown)'),
          'channelCount: ' + (settings.channelCount || '(unknown)')
        ].join('\\n');
        setStatus('Microphone active. Speak and watch the meter.');
        context = new AudioContextClass();
        await context.resume();
        const source = context.createMediaStreamSource(stream);
        analyser = context.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        tick();
        scheduleMicRecycle();
        if (options.autoReport) {
          const testLabel = micSelect.options[micSelect.selectedIndex]?.textContent || 'selected input';
          setTimeout(() => {
            setStatus(testLabel + ' level: ' + lastLevel + '%');
          }, 1500);
        }
      } catch (error) {
        setStatus('Mic failed: ' + (error.name || 'Error') + (error.message ? ' - ' + error.message : ''));
      }
    }

    async function stop(options = {}) {
      if (micRestartTimer) {
        clearTimeout(micRestartTimer);
        micRestartTimer = null;
      }
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      analyser = null;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        stream = null;
      }
      if (context) {
        try { await context.close(); } catch (error) {}
        context = null;
      }
      bar.style.width = '0%';
      meterValue.textContent = '0%';
      activeInput.textContent = 'None yet';
      if (!options.quiet) setStatus('Stopped');
      await listDevices();
    }

    async function resetUsbAudio() {
      setStatus('Resetting USB audio path');
      await stop({ quiet: true });
      refreshFrameoAudioHardware();
      await wait(900);
      await readOsAudioDevices();
      setStatus('USB audio reset. Start mic test again.');
    }

    async function testSelectedInput() {
      await start({ autoReport: true });
    }

    secure.textContent = window.isSecureContext ? 'yes' : 'no';
    apis.textContent = apiSummary();
    listDevices();
    readOsAudioDevices();
    audioWatchdogTimer = setInterval(refreshFrameoAudioHardware, 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshFrameoAudioHardware();
    });
    window.addEventListener('focus', refreshFrameoAudioHardware);
    document.getElementById('refreshDevices').addEventListener('click', listDevices);
    document.getElementById('readOsDevices').addEventListener('click', readOsAudioDevices);
    document.getElementById('resetAudio').addEventListener('click', resetUsbAudio);
    document.getElementById('unlockLabels').addEventListener('click', unlockLabels);
    document.getElementById('start').addEventListener('click', testSelectedInput);
    document.getElementById('stop').addEventListener('click', stop);
    window.addEventListener('beforeunload', () => {
      if (audioWatchdogTimer) clearInterval(audioWatchdogTimer);
      stop();
    });

    // ── Screen Dim settings ──────────────────────────────────────────────────
    const dimIdle = document.getElementById('dimIdle');
    const dimLevel = document.getElementById('dimLevel');
    const brightLevel = document.getElementById('brightLevel');
    const dimStatus = document.getElementById('dimStatus');

    function loadDimSettings() {
      dimIdle.value = localStorage.getItem('panelDimIdle') || '30';
      dimLevel.value = localStorage.getItem('panelDimLevel') || '2';
      brightLevel.value = localStorage.getItem('panelBrightLevel') || '26';
    }

    function applyDimSettings() {
      const idle = Math.max(10, parseInt(dimIdle.value) || 30);
      const dim = Math.min(255, Math.max(0, parseInt(dimLevel.value) || 2));
      const bright = Math.min(255, Math.max(0, parseInt(brightLevel.value) || 26));
      dimIdle.value = idle; dimLevel.value = dim; brightLevel.value = bright;
      localStorage.setItem('panelDimIdle', idle);
      localStorage.setItem('panelDimLevel', dim);
      localStorage.setItem('panelBrightLevel', bright);
      const hasFullyRun = typeof fully !== 'undefined' && typeof fully.runCommand === 'function';
      if (!hasFullyRun) {
        dimStatus.textContent = 'Saved locally. Fully Kiosk bridge unavailable — apply on device.';
        return;
      }
      try {
        fully.runCommand(
          '/system/xbin/su 0 sh -c ' +
          "'echo IDLE=" + idle + " > /data/local/screen-dim.conf && " +
          "echo DIM=" + dim + " >> /data/local/screen-dim.conf && " +
          "echo BRIGHT=" + bright + " >> /data/local/screen-dim.conf'"
        );
        fully.runCommand(
          "/system/xbin/su 0 sh -c 'pkill -f screen-dim.sh 2>/dev/null; sleep 1; " +
          "rm -f /data/local/tmp/.sdim.lock /data/local/tmp/.sdim.watcher; " +
          "nohup sh /data/local/screen-dim.sh >/data/local/tmp/screen-dim.log 2>&1 </dev/null &'"
        );
        dimStatus.textContent = 'Applied. Daemon restarting…';
      } catch (e) {
        dimStatus.textContent = 'Error: ' + (e.message || String(e));
      }
    }

    loadDimSettings();
    document.getElementById('applyDim').addEventListener('click', applyDimSettings);

    // ── Auto App Switch settings ─────────────────────────────────────────────
    const autoSwitchEnabled = document.getElementById('autoSwitchEnabled');
    const autoSwitchApp = document.getElementById('autoSwitchApp');
    const autoSwitchMinutes = document.getElementById('autoSwitchMinutes');
    const autoSwitchCustomApp = document.getElementById('autoSwitchCustomApp');
    const customAppField = document.getElementById('customAppField');
    const switchStatus = document.getElementById('switchStatus');

    const KNOWN_APPS = ['net.frameo.frame', 'com.android.launcher3'];

    function loadSwitchSettings() {
      autoSwitchEnabled.checked = localStorage.getItem('panelAutoSwitch') === 'true';
      const pkg = localStorage.getItem('panelAutoSwitchApp') || 'net.frameo.frame';
      autoSwitchMinutes.value = localStorage.getItem('panelAutoSwitchMinutes') || '5';
      if (KNOWN_APPS.includes(pkg)) {
        autoSwitchApp.value = pkg;
      } else {
        autoSwitchApp.value = '__custom__';
        autoSwitchCustomApp.value = pkg;
        customAppField.style.display = '';
      }
    }

    function saveSwitchSettings() {
      let pkg = autoSwitchApp.value === '__custom__'
        ? (autoSwitchCustomApp.value.trim() || 'net.frameo.frame')
        : autoSwitchApp.value;
      const minutes = Math.max(1, parseInt(autoSwitchMinutes.value) || 5);
      autoSwitchMinutes.value = minutes;
      localStorage.setItem('panelAutoSwitch', autoSwitchEnabled.checked ? 'true' : 'false');
      localStorage.setItem('panelAutoSwitchApp', pkg);
      localStorage.setItem('panelAutoSwitchMinutes', minutes);
      switchStatus.textContent = autoSwitchEnabled.checked
        ? 'Enabled — switches to ' + pkg + ' after ' + minutes + ' min idle. Reload dashboard to activate.'
        : 'Disabled. Reload dashboard to deactivate.';
    }

    autoSwitchApp.addEventListener('change', () => {
      customAppField.style.display = autoSwitchApp.value === '__custom__' ? '' : 'none';
    });

    loadSwitchSettings();
    document.getElementById('saveSwitch').addEventListener('click', saveSwitchSettings);
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

function plainTestHtml(ib = '') {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Panel Plain Test</title>
  ${ingressHeadScript(ib)}
</head>
<body style="margin:0;background:#102030;color:white;font:24px Arial;padding:28px">
  <h1 style="margin-top:0">Panel Plain Test</h1>
  <p>If you can read this in Fully Kiosk over HTTPS, TLS and basic rendering work.</p>
  <p><a style="color:#7dd3fc" href="${ib}/cameras">Open cameras</a></p>
  <p id="js">JavaScript not checked yet.</p>
  <script>
    document.getElementById('js').textContent = 'JavaScript works. Secure context: ' + window.isSecureContext;
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

// A desktop-oriented Lovelace card composer.  It deliberately lives entirely
// in the browser: drafts are saved in localStorage and export is an explicit
// copy/download action, so opening the builder can never change an HA
// dashboard or this panel's own config.
function visualBuilderHtml(ib = '') {
  return String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>HA Light Panel · Card Builder</title>
  ${ingressHeadScript(ib)}
  <style>
    :root { color-scheme: dark; --bg:#09121c; --panel:#101d2a; --panel2:#142537; --line:#294154; --text:#edf5fb; --muted:#91a7b8; --blue:#38bdf8; --mint:#2dd4bf; --danger:#fb7185; }
    * { box-sizing:border-box; }
    body { margin:0; min-width:960px; background:var(--bg); color:var(--text); font:14px/1.45 Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    button, input, select, textarea { font:inherit; }
    button { border:0; border-radius:8px; padding:9px 12px; cursor:pointer; color:#062032; background:var(--blue); font-weight:750; }
    button.secondary { color:var(--text); background:#22384a; } button.quiet { color:var(--muted); background:transparent; border:1px solid var(--line); } button.danger { color:#fff; background:#be3450; }
    button:hover { filter:brightness(1.1); } button:disabled { opacity:.45; cursor:not-allowed; }
    header { height:68px; display:flex; align-items:center; gap:16px; padding:0 24px; border-bottom:1px solid var(--line); background:#0c1722; position:sticky; top:0; z-index:5; }
    .brand { font-size:17px; font-weight:800; white-space:nowrap; } .brand small { color:var(--mint); font-weight:700; margin-left:7px; }
    .header-actions { display:flex; align-items:center; gap:8px; margin-left:auto; } .saved { color:var(--muted); font-size:12px; }
    main { display:grid; grid-template-columns:235px minmax(510px, 1fr) 310px; gap:0; min-height:calc(100vh - 68px); }
    aside { padding:19px; background:#0c1722; border-right:1px solid var(--line); } aside.right { border-right:0; border-left:1px solid var(--line); }
    h2 { margin:0 0 12px; font-size:13px; text-transform:uppercase; letter-spacing:.09em; color:var(--muted); } h3 { margin:18px 0 8px; font-size:13px; }
    .type-list { display:grid; gap:7px; } .type { text-align:left; padding:11px; color:var(--text); background:var(--panel); border:1px solid var(--line); } .type span { display:block; color:var(--muted); font-size:11px; font-weight:500; margin-top:2px; }
    .help { margin-top:22px; padding:13px; color:var(--muted); background:#102131; border:1px solid var(--line); border-radius:10px; font-size:12px; } .help strong { color:var(--text); }
    .workspace { min-width:0; padding:23px; } .workspace-title { display:flex; justify-content:space-between; align-items:start; margin-bottom:18px; } .workspace-title h1 { font-size:22px; margin:0; } .workspace-title p { margin:3px 0 0; color:var(--muted); }
    .canvas { min-height:calc(100vh - 165px); display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); grid-auto-rows:minmax(160px,auto); gap:14px; align-content:start; padding:18px; border:1px dashed #35546a; border-radius:14px; background:linear-gradient(90deg,rgba(56,189,248,.025) 1px,transparent 1px),linear-gradient(rgba(56,189,248,.025) 1px,transparent 1px),#0b1723; background-size:24px 24px; }
    .empty { grid-column:1/-1; padding:70px 20px; text-align:center; color:var(--muted); } .empty b { display:block; color:var(--text); font-size:17px; margin-bottom:5px; }
    .card { position:relative; min-width:0; min-height:160px; padding:16px; overflow:hidden; border:1px solid var(--line); border-radius:12px; background:var(--panel); cursor:pointer; box-shadow:0 8px 20px rgba(0,0,0,.12); } .card.selected { outline:2px solid var(--blue); border-color:transparent; } .card:hover .card-tools { opacity:1; }
    .card-tools { position:absolute; top:9px; right:9px; display:flex; gap:4px; opacity:0; transition:.12s; } .card-tools button { width:27px; height:27px; padding:0; color:var(--text); background:#20384a; } .card-tools button:last-child { color:#fecdd3; }
    .eyebrow { color:var(--mint); font-size:10px; font-weight:800; letter-spacing:.1em; text-transform:uppercase; } .card-name { margin-top:7px; font-size:18px; font-weight:750; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .entity { margin-top:3px; color:var(--muted); font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .big-state { margin-top:27px; font-size:35px; font-weight:800; } .caption { color:var(--muted); font-size:12px; } .button-preview { display:flex; align-items:center; justify-content:space-between; margin-top:27px; padding:12px; border-radius:8px; background:#1f6176; font-weight:750; } .gauge { width:90px; height:90px; border:10px solid var(--mint); border-left-color:#244457; border-bottom-color:#244457; border-radius:50%; margin:18px auto 0; display:grid; place-content:center; font-size:19px; font-weight:800; } .rows { margin-top:14px; border-top:1px solid var(--line); } .row { display:flex; justify-content:space-between; padding:8px 0; border-bottom:1px solid var(--line); color:#cde0ec; } .markdown { margin-top:15px; padding:11px; white-space:pre-wrap; background:#0b1621; border-radius:7px; color:#cedae5; } .picture { height:72px; margin-top:15px; display:grid; place-items:center; color:#9fb7c8; border-radius:8px; background:linear-gradient(135deg,#294c62,#162b3a); }
    .field { display:grid; gap:5px; margin-bottom:12px; } label { color:var(--muted); font-size:12px; font-weight:650; } input, select, textarea { width:100%; padding:9px 10px; color:var(--text); background:#101f2d; border:1px solid var(--line); border-radius:7px; outline:none; } input:focus, select:focus, textarea:focus { border-color:var(--blue); } textarea { min-height:72px; resize:vertical; }
    .inspector-empty { margin-top:45px; color:var(--muted); text-align:center; } .card-actions { display:flex; gap:7px; margin-top:17px; flex-wrap:wrap; } .tiny { color:var(--muted); font-size:11px; }
    dialog { width:min(760px,calc(100vw - 48px)); max-height:calc(100vh - 48px); padding:0; color:var(--text); background:#101d2a; border:1px solid #42627a; border-radius:14px; box-shadow:0 20px 70px #000a; } dialog::backdrop { background:#000a; } .dialog-head { display:flex; align-items:center; gap:12px; padding:17px 20px; border-bottom:1px solid var(--line); } .dialog-head h2 { margin:0; color:var(--text); text-transform:none; letter-spacing:0; font-size:17px; } .dialog-body { padding:20px; } .dialog-body textarea { min-height:260px; font:12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; } .dialog-foot { display:flex; justify-content:flex-end; gap:8px; padding:0 20px 20px; } .notice { min-height:18px; margin-top:8px; color:#fcd34d; font-size:12px; }
    @media (max-width:1100px) { main { grid-template-columns:210px minmax(450px,1fr) 275px; } .workspace { padding:15px; } aside { padding:14px; } }
  </style>
</head>
<body>
  <header>
    <div class="brand">HA Light Panel <small>Card Builder</small></div>
    <div class="saved" id="saved">Draft saved in this browser</div>
    <div class="header-actions"><button class="secondary" id="import">Import YAML</button><button class="secondary" id="copy">Copy YAML</button><button id="download">Download</button></div>
  </header>
  <main>
    <aside><h2>Add a card</h2><div class="type-list" id="types"></div><div class="help"><strong>A private workspace.</strong><br>Your draft stays in this browser until you choose Copy or Download. Paste the resulting YAML into a Home Assistant dashboard in Edit mode.</div></aside>
    <section class="workspace"><div class="workspace-title"><div><h1>Build your dashboard</h1><p>Choose a card, then tune it in the inspector.</p></div><button class="quiet" id="clear">New draft</button></div><div class="canvas" id="canvas"></div></section>
    <aside class="right"><h2>Inspector</h2><div id="inspector"></div></aside>
  </main>
  <datalist id="entityChoices"></datalist>
  <dialog id="yamlDialog"><div class="dialog-head"><h2 id="dialogTitle">Import Home Assistant YAML</h2><button class="quiet" id="closeDialog">Close</button></div><div class="dialog-body"><p class="tiny" id="dialogHint">Paste one card, a <code>cards:</code> list, or dashboard YAML. Common card properties are brought into the visual editor; anything unfamiliar remains editable in Home Assistant after export.</p><textarea id="yamlText" spellcheck="false" placeholder="type: entities\ntitle: Kitchen\nentities:\n  - entity: light.kitchen\n    name: Pendants"></textarea><div class="notice" id="notice"></div></div><div class="dialog-foot"><button class="secondary" id="closeDialog2">Cancel</button><button id="importConfirm">Import cards</button></div></dialog>
  <script>
  (function () {
    var storageKey = 'ha-light-panel-card-builder-v1';
    var types = [
      { type:'entities', label:'Entities', hint:'A grouped list of entities', entity:'light.kitchen', title:'Room controls', entities:['light.kitchen','switch.fan'] },
      { type:'button', label:'Button', hint:'A tappable entity control', entity:'light.kitchen', title:'Kitchen light' },
      { type:'entity', label:'Entity', hint:'One entity and its state', entity:'sensor.living_room_temperature', title:'Living room' },
      { type:'sensor', label:'Sensor', hint:'A compact graph-ready sensor', entity:'sensor.energy_today', title:'Energy today' },
      { type:'gauge', label:'Gauge', hint:'A visual numeric range', entity:'sensor.humidity', title:'Humidity' },
      { type:'markdown', label:'Markdown', hint:'A note, heading, or instructions', title:'Welcome home', content:'## Good evening\nEverything looks comfortable.' },
      { type:'picture-entity', label:'Picture entity', hint:'An image-backed entity card', entity:'camera.front_door', title:'Front door' }
    ];
    var cards = [];
    var entityChoices = [];
    var selectedId = '';
    var $ = function (id) { return document.getElementById(id); };
    function uid() { return 'card-' + Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
    function escapeHtml(value) { var d = document.createElement('div'); d.textContent = String(value || ''); return d.innerHTML; }
    function clean(value) { return String(value || '').replace(/^['"]|['"]$/g, '').trim(); }
    function defaultCard(spec) { return { id:uid(), type:spec.type, title:spec.title || '', entity:spec.entity || '', icon:'', secondaryInfo:'', content:spec.content || '', entities:(spec.entities || []).slice(), span:1, showName:true, showState:true }; }
    function save() { localStorage.setItem(storageKey, JSON.stringify(cards)); $('saved').textContent = 'Saved ' + new Date().toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}); }
    function load() { try { cards = JSON.parse(localStorage.getItem(storageKey) || '[]'); if (!Array.isArray(cards)) cards=[]; } catch (_) { cards=[]; } }
    function selected() { return cards.find(function (card) { return card.id === selectedId; }); }
    function add(type) { var spec = types.find(function (item) { return item.type === type; }); var card = defaultCard(spec); cards.push(card); selectedId=card.id; commit(); }
    function commit() { save(); render(); }
    function cardPreview(card) {
      var heading = escapeHtml(card.title || card.entity || 'Untitled card'); var entity = escapeHtml(card.entity || 'No entity selected'); var type = escapeHtml(card.type.replace(/-/g,' '));
      var body = '';
      if (card.type === 'entities') { body = '<div class="rows">' + (card.entities.length ? card.entities : ['Add entities in the inspector']).slice(0,4).map(function(e){ return '<div class="row"><span>' + escapeHtml(e) + '</span><span>›</span></div>'; }).join('') + '</div>'; }
      else if (card.type === 'button') body = '<div class="button-preview"><span>' + (card.icon ? escapeHtml(card.icon) + ' ' : '') + 'Tap to toggle</span><span>ON</span></div>';
      else if (card.type === 'gauge') body = '<div class="gauge">68%</div>';
      else if (card.type === 'markdown') body = '<div class="markdown">' + escapeHtml(card.content || 'Add a note in the inspector') + '</div>';
      else if (card.type === 'picture-entity') body = '<div class="picture">Image preview</div><div class="caption" style="margin-top:8px">Camera · available</div>';
      else body = '<div class="big-state">72<span style="font-size:17px">°</span></div><div class="caption">Current state' + (card.secondaryInfo ? ' · ' + escapeHtml(card.secondaryInfo) : '') + '</div>';
      return '<article class="card' + (card.id === selectedId ? ' selected' : '') + '" data-id="' + card.id + '" style="grid-column:span ' + Math.min(3,Math.max(1,Number(card.span)||1)) + '"><div class="card-tools"><button data-move="up" title="Move earlier">↑</button><button data-move="down" title="Move later">↓</button><button data-remove="yes" title="Delete">×</button></div><div class="eyebrow">' + type + '</div><div class="card-name">' + heading + '</div>' + (card.type === 'markdown' ? '' : '<div class="entity">' + entity + '</div>') + body + '</article>';
    }
    function renderCanvas() { $('canvas').innerHTML = cards.length ? cards.map(cardPreview).join('') : '<div class="empty"><b>Your canvas is ready.</b>Pick a card type on the left, or import the YAML from a dashboard you already use.</div>'; }
    function field(label, key, value, kind) { return '<div class="field"><label>' + label + '</label>' + (kind === 'select' ? '<select data-field="' + key + '"><option value="1"' + (Number(value)===1?' selected':'') + '>One column</option><option value="2"' + (Number(value)===2?' selected':'') + '>Two columns</option><option value="3"' + (Number(value)===3?' selected':'') + '>Full width</option></select>' : '<' + (kind === 'textarea' ? 'textarea' : 'input') + ' data-field="' + key + '"' + (key === 'entity' ? ' list="entityChoices"' : '') + ' value="' + (kind === 'textarea' ? '' : escapeHtml(value)) + '"' + (kind === 'textarea' ? '>' + escapeHtml(value) + '</textarea>' : '>') + '</div>'); }
    function renderInspector() {
      var card = selected(); if (!card) { $('inspector').innerHTML='<div class="inspector-empty">Select a card to change its details.</div>'; return; }
      var html = field('Card title / name','title',card.title) + (card.type === 'markdown' ? field('Markdown content','content',card.content,'textarea') : field('Entity ID','entity',card.entity));
      if (card.type !== 'markdown') html += field('Icon (optional)','icon',card.icon) + field('Secondary info (optional)','secondaryInfo',card.secondaryInfo);
      if (card.type === 'entities') html += field('Entities, one per line','entities',card.entities.join('\n'),'textarea');
      html += field('Canvas width','span',card.span,'select') + '<div class="card-actions"><button class="secondary" id="duplicate">Duplicate</button><button class="danger" id="delete">Delete</button></div><p class="tiny">The visual canvas is a helpful approximation. Home Assistant renders the final card using your theme and installed custom cards.</p>';
      $('inspector').innerHTML=html;
    }
    function renderTypes() { $('types').innerHTML=types.map(function(spec){ return '<button class="type" data-type="' + spec.type + '">' + spec.label + '<span>' + spec.hint + '</span></button>'; }).join(''); }
    function render() { renderCanvas(); renderInspector(); }
    function renderEntityChoices() { $('entityChoices').innerHTML=entityChoices.map(function(item){ return '<option value="' + escapeHtml(item.id) + '">' + escapeHtml(item.name || item.id) + '</option>'; }).join(''); }
    async function loadEntityChoices() { try { var response=await fetch('/builder/entities',{cache:'no-store'}); var payload=await response.json(); if (!payload.ok) throw new Error(payload.error || 'not connected'); entityChoices=payload.entities || []; renderEntityChoices(); $('saved').textContent=entityChoices.length+' Home Assistant entities ready'; } catch (_) { $('saved').textContent='Offline draft · HA entity suggestions unavailable'; } }
    function yamlScalar(value) { var raw=String(value || ''); if (!raw || /[:#{}\[\],&*!|>'"%@]|^[-?]|^(true|false|null|yes|no|on|off|\d+)$/i.test(raw) || /^\s|\s$/.test(raw)) return JSON.stringify(raw); return raw; }
    function cardYaml(card, indent) { var s=indent || ''; var rows=[s + 'type: ' + yamlScalar(card.type)]; if (card.title) rows.push(s + (card.type==='markdown' ? 'title' : 'name') + ': ' + yamlScalar(card.title)); if (card.entity && card.type!=='entities' && card.type!=='markdown') rows.push(s+'entity: '+yamlScalar(card.entity)); if (card.icon) rows.push(s+'icon: '+yamlScalar(card.icon)); if (card.secondaryInfo && card.type!=='markdown') rows.push(s+'secondary_info: '+yamlScalar(card.secondaryInfo)); if (card.type==='entities') { rows.push(s+'entities:'); (card.entities || []).filter(Boolean).forEach(function(entity){ rows.push(s+'  - entity: '+yamlScalar(entity)); }); } if (card.type==='markdown' && card.content) { rows.push(s+'content: |'); card.content.split('\n').forEach(function(line){ rows.push(s+'  '+line); }); } return rows.join('\n'); }
    function outputYaml() { return 'cards:\n' + cards.map(function(card){ return cardYaml(card,'  ').replace(/^  type:/,'  - type:'); }).join('\n'); }
    function importYaml(text) {
      var lines=String(text || '').replace(/\r/g,'').split('\n'); var candidates=[];
      for (var i=0;i<lines.length;i++) { var match=lines[i].match(/^(\s*)(?:-\s+)?type:\s*(.+?)\s*$/); if (!match) continue; var indent=match[1].length; var end=i+1; while(end<lines.length) { var next=lines[end].match(/^(\s*)(?:-\s+)?type:\s*(.+?)\s*$/); if(next && next[1].length<=indent) break; end++; } var block=lines.slice(i,end); var type=clean(match[2]); if (type==='vertical-stack' || type==='horizontal-stack' || type==='grid') continue; var read=function(key){ var re=new RegExp('^\\s*'+key+':\\s*(.+?)\\s*$'); for(var j=0;j<block.length;j++){var m=block[j].match(re);if(m)return clean(m[1]);}return ''; }; var entities=[]; block.forEach(function(line){var e=line.match(/^\s*-\s+entity:\s*(.+?)\s*$/);if(e)entities.push(clean(e[1]));}); var content=''; var contentAt=block.findIndex(function(line){return /^\s*content:\s*[>|]/.test(line);}); if(contentAt>=0) content=block.slice(contentAt+1).filter(function(line){return line.trim();}).map(function(line){return line.replace(/^\s{2,}/,'');}).join('\n'); candidates.push({id:uid(), type:type, title:read('title') || read('name'), entity:read('entity'), icon:read('icon'), secondaryInfo:read('secondary_info'), content:content, entities:entities, span:1, showName:true, showState:true}); }
      if (!candidates.length && /^\s*type:/.test(text)) { throw new Error('Could not read that card. Check that its type is on a line like “type: entities”.'); } if (!candidates.length) throw new Error('No Lovelace cards found. Paste YAML containing one or more “type:” lines.'); cards=candidates; selectedId=cards[0].id; commit(); return candidates.length;
    }
    $('types').addEventListener('click',function(event){ var type=event.target.closest('[data-type]'); if(type) add(type.dataset.type); });
    $('canvas').addEventListener('click',function(event){ var action=event.target.closest('[data-remove],[data-move]'); var cardNode=event.target.closest('.card'); if(!cardNode)return; var id=cardNode.dataset.id; var index=cards.findIndex(function(card){return card.id===id;}); if(action&&action.dataset.remove){cards.splice(index,1);selectedId=cards[0]?cards[0].id:'';commit();return;} if(action&&action.dataset.move){var target=action.dataset.move==='up'?index-1:index+1;if(target>=0&&target<cards.length){var taken=cards.splice(index,1)[0];cards.splice(target,0,taken);commit();}return;} selectedId=id;render(); });
    $('inspector').addEventListener('input',function(event){ var card=selected(); if(!card||!event.target.dataset.field)return; var key=event.target.dataset.field; card[key]=key==='entities'?event.target.value.split('\n').map(function(x){return x.trim();}).filter(Boolean):event.target.value; commit(); });
    $('inspector').addEventListener('change',function(event){ var card=selected(); if(card&&event.target.dataset.field){card[event.target.dataset.field]=event.target.value;commit();} });
    $('inspector').addEventListener('click',function(event){ var card=selected(); if(event.target.id==='delete'&&card){cards=cards.filter(function(x){return x.id!==card.id;});selectedId=cards[0]?cards[0].id:'';commit();} if(event.target.id==='duplicate'&&card){var clone=JSON.parse(JSON.stringify(card));clone.id=uid();cards.splice(cards.indexOf(card)+1,0,clone);selectedId=clone.id;commit();} });
    $('clear').onclick=function(){ if(confirm('Start a new empty draft? Your current local draft will be replaced.')){cards=[];selectedId='';commit();} };
    var dialog=$('yamlDialog'); $('import').onclick=function(){ $('dialogTitle').textContent='Import Home Assistant YAML'; $('yamlText').value=''; $('notice').textContent=''; dialog.showModal(); }; $('closeDialog').onclick=$('closeDialog2').onclick=function(){dialog.close();}; $('importConfirm').onclick=function(){try{var count=importYaml($('yamlText').value);dialog.close();$('saved').textContent='Imported '+count+' card'+(count===1?'':'s')+' · saved locally';}catch(error){$('notice').textContent=error.message;}};
    $('copy').onclick=async function(){ if(!cards.length){alert('Add or import a card first.');return;} try{await navigator.clipboard.writeText(outputYaml());$('saved').textContent='YAML copied to clipboard';}catch(_){$('yamlText').value=outputYaml();$('dialogTitle').textContent='Copy your YAML';$('notice').textContent='Your browser blocked automatic clipboard access. Select and copy the text below.';dialog.showModal();} };
    $('download').onclick=function(){ if(!cards.length){alert('Add or import a card first.');return;} var blob=new Blob([outputYaml()+'\n'],{type:'text/yaml'});var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='lovelace-cards.yaml';a.click();setTimeout(function(){URL.revokeObjectURL(a.href);},0); };
    load(); renderTypes(); render(); loadEntityChoices();
  })();
  </script>
</body>
</html>`;
}

// The panel editor uses the same calm, desktop-first shell as the original
// composer, but edits this project's own config model. It deliberately keeps
// changes in-browser until the owner copies or downloads config.json.
function panelLayoutBuilderHtml(ib = '') {
  return String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HA Light Panel · Layout Builder</title>${ingressHeadScript(ib)}
<style>
:root{color-scheme:dark;--bg:#09121c;--panel:#101d2a;--panel2:#142537;--line:#294154;--text:#edf5fb;--muted:#91a7b8;--blue:#38bdf8;--mint:#2dd4bf;--danger:#fb7185}*{box-sizing:border-box}body{margin:0;min-width:980px;background:var(--bg);color:var(--text);font:14px/1.45 Inter,ui-sans-serif,system-ui,sans-serif}button,input,select,textarea{font:inherit}button{border:0;border-radius:8px;padding:9px 12px;cursor:pointer;color:#062032;background:var(--blue);font-weight:750}button.secondary{color:var(--text);background:#22384a}button.quiet{color:var(--muted);background:transparent;border:1px solid var(--line)}button.danger{color:#fff;background:#be3450}button:hover{filter:brightness(1.1)}header{height:68px;display:flex;align-items:center;gap:16px;padding:0 24px;border-bottom:1px solid var(--line);background:#0c1722;position:sticky;top:0;z-index:5}.brand{font-size:17px;font-weight:800;white-space:nowrap}.brand small{color:var(--mint);font-weight:700;margin-left:7px}.saved{color:var(--muted);font-size:12px}.header-actions{display:flex;align-items:center;gap:8px;margin-left:auto}main{display:grid;grid-template-columns:235px minmax(550px,1fr) 320px;min-height:calc(100vh - 68px)}aside{padding:19px;background:#0c1722;border-right:1px solid var(--line)}aside.right{border-right:0;border-left:1px solid var(--line)}h2{margin:0 0 12px;font-size:13px;text-transform:uppercase;letter-spacing:.09em;color:var(--muted)}.type-list{display:grid;gap:7px}.type{text-align:left;padding:11px;color:var(--text);background:var(--panel);border:1px solid var(--line)}.type span{display:block;color:var(--muted);font-size:11px;font-weight:500;margin-top:2px}.help{margin-top:22px;padding:13px;color:var(--muted);background:#102131;border:1px solid var(--line);border-radius:10px;font-size:12px}.help strong{color:var(--text)}.workspace{min-width:0;padding:23px}.workspace-title{display:flex;justify-content:space-between;align-items:start;gap:12px;margin-bottom:18px}.workspace-title h1{font-size:22px;margin:0}.workspace-title p{margin:3px 0 0;color:var(--muted)}.canvas-frame{overflow:auto;padding:15px;border:1px dashed #35546a;border-radius:14px;background:#07121d}.canvas{position:relative;margin:auto;min-width:500px;border-radius:9px;overflow:hidden;background:radial-gradient(circle at 18% 12%,#163847,#091720 52%,#050a0f);box-shadow:0 18px 42px #0008}.canvas:before{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,rgba(56,189,248,.045) 1px,transparent 1px),linear-gradient(rgba(56,189,248,.045) 1px,transparent 1px);background-size:4% 5%;opacity:.6}.card{position:absolute;overflow:visible;min-width:34px;min-height:28px;cursor:grab;touch-action:none}.card.selected .native-card{outline:2px solid var(--blue);outline-offset:3px}.native-card{position:absolute;inset:0;overflow:hidden;border:1px solid rgba(255,255,255,.12);border-radius:8px;background:var(--card-bg,#102131);box-shadow:0 7px 18px #0004;padding:9%}.accent{position:absolute;top:0;left:0;right:0;height:4px;background:var(--accent,#22c55e)}.card-kind{color:var(--accent,#2dd4bf);font-size:7px;font-weight:800;letter-spacing:.12em;text-transform:uppercase}.card-title{margin-top:7%;font-size:var(--title-size,14px);font-weight:700;color:var(--card-text,#eef8ff);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.card-value{margin-top:11%;font-size:var(--value-size,34px);font-weight:850;color:var(--card-text,#fff);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.card-sub{margin-top:3%;font-size:calc(var(--title-size,14px) * .75);color:#a8bdc9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.card-tools{position:absolute;top:-12px;right:-12px;display:flex;gap:3px;opacity:0;transition:.12s;z-index:2}.card:hover .card-tools,.card.selected .card-tools{opacity:1}.card-tools button{width:25px;height:25px;padding:0;color:#dbeaf4;background:#20384a}.resize{position:absolute;right:-5px;bottom:-5px;width:14px;height:14px;border:2px solid #d9f6ff;border-radius:3px;background:var(--blue);cursor:nwse-resize;z-index:3}.empty{padding:36% 12px;text-align:center;color:var(--muted)}.empty b{display:block;color:var(--text);font-size:17px;margin-bottom:5px}.toolbar{display:flex;gap:7px;align-items:center}.toolbar select{width:auto}.field{display:grid;gap:5px;margin-bottom:12px}.field-row{display:grid;grid-template-columns:1fr 1fr;gap:9px}.section{margin:19px 0 10px;padding-top:14px;border-top:1px solid var(--line);color:var(--mint);font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}label{color:var(--muted);font-size:12px;font-weight:650}input,select,textarea{width:100%;padding:9px 10px;color:var(--text);background:#101f2d;border:1px solid var(--line);border-radius:7px;outline:none}input:focus,select:focus,textarea:focus{border-color:var(--blue)}.inspector-empty{margin-top:45px;color:var(--muted);text-align:center}.card-actions{display:flex;gap:7px;margin-top:17px;flex-wrap:wrap}.tiny{color:var(--muted);font-size:11px;line-height:1.45}.mode-toggle{display:flex;gap:5px}.mode-toggle button{padding:6px 8px;font-size:11px}.mode-toggle button.active{color:#062032;background:var(--mint)}@media(max-width:1120px){main{grid-template-columns:205px minmax(480px,1fr) 285px}.workspace{padding:15px}aside{padding:14px}}
</style><style>.check{display:flex;align-items:center;gap:8px;margin:9px 0;color:var(--text)}.check input{width:auto;accent-color:var(--mint)}textarea{min-height:70px;resize:vertical}</style></head><body>
<header><div class="brand">HA Light Panel <small>Layout Builder</small></div><div class="saved" id="saved">Loading your complete SVG panel…</div><div class="header-actions"><button class="secondary" id="reload">Reset to saved panel</button><button class="secondary" id="copy">Copy config</button><button id="download">Download config</button></div></header>
<main><aside><h2>Add to panel</h2><div class="type-list" id="types"></div><div class="help"><strong>Generic SVG card workspace.</strong><br>Display cards can bind any Home Assistant entity or attribute. Action buttons call configured services or scripts and can show confirmation, success, and failure modals. Imported SVG regions remain editable without defining what new cards must be.</div></aside><section class="workspace"><div class="workspace-title"><div><h1>Design your panel</h1><p>Imported regions load first. Add general-purpose display, action, or text cards anywhere on the canvas.</p></div><div class="toolbar"><select id="preset" aria-label="Canvas size"></select><div class="mode-toggle"><button class="active" data-mode="landscape">Landscape</button><button data-mode="portrait">Portrait</button></div></div></div><div class="canvas-frame"><div id="canvas" class="canvas"></div></div></section><aside class="right"><h2>Inspector</h2><div id="inspector"></div></aside></main><datalist id="entityChoices"></datalist>
<script>(function(){
var presets=[{id:'frameo',name:'Frameo / 1280 × 800',w:1280,h:800},{id:'tablet',name:'Tablet / 1920 × 1200',w:1920,h:1200},{id:'wide',name:'Widescreen / 1920 × 1080',w:1920,h:1080},{id:'portrait',name:'Portrait tablet / 800 × 1280',w:800,h:1280}];
var types=[{type:'display',label:'Display card',hint:'Show any entity, attribute, and optional secondary value'},{type:'action',label:'Action button',hint:'Run a Home Assistant service or script with optional modals'},{type:'text',label:'Text card',hint:'A title or fixed message in your panel style'}];
var nativeDefaults=[{id:'topCard0',title:'Blink system',summary:'Alarm state and arm control',x:24,y:20,w:230,h:112},{id:'topCard1',title:'Current mode',summary:'Live HVAC operating mode',x:270,y:20,w:230,h:112},{id:'topCard2',title:'Comfort band',summary:'Heat and cool targets',x:516,y:20,w:230,h:112},{id:'topCard3',title:'Outside',summary:'Outdoor temperature',x:762,y:20,w:230,h:112},{id:'topCard4',title:'HA box',summary:'Home Assistant host health',x:1008,y:20,w:248,h:112},{id:'roomsPanel',title:'Rooms & thermostats',summary:'Room cards and safety actions',x:24,y:156,w:776,h:620},{id:'btnBalance',title:'Balance rooms',summary:'Airflow-assist action',parent:'roomsPanel',x:24,y:532,w:226,h:70},{id:'btnAlarms',title:'Smoke & CO alarms',summary:'Safety status action',parent:'roomsPanel',x:275,y:532,w:226,h:70},{id:'btnSilence',title:'Smoke alarm status',summary:'Silence active alarms',parent:'roomsPanel',x:526,y:532,w:226,h:70},{id:'controls',title:'Family target & controls',summary:'Comfort, status, cameras, settings',x:824,y:156,w:432,h:620}];
var draft={canvas:{preset:'frameo',w:1280,h:800,responsive:'auto'},cards:[]},sourceConfig={},entityChoices=[],selectedId='',mode='landscape',drag=null;
var $=function(id){return document.getElementById(id)};function uid(){return 'panel-'+Date.now().toString(36)+Math.random().toString(36).slice(2,7)}function clone(v){return JSON.parse(JSON.stringify(v||{}))}function esc(v){var d=document.createElement('div');d.textContent=String(v||'');return d.innerHTML}function number(v,fallback){var n=Number(v);return Number.isFinite(n)?n:fallback}function specParts(spec){if(typeof spec==='string')return{entity:spec,attribute:''};if(spec&&typeof spec==='object')return{entity:spec.entity||'',attribute:spec.attribute||''};return{entity:'',attribute:''}}function spec(entity,attribute){return attribute?{entity:entity,attribute:attribute}:entity}
function actionDataText(value){try{return JSON.stringify(value&&typeof value==='object'?value:{},null,2)}catch(_){return '{}'}}function nativeCard(definition,style,fallbackAction){style=style||{};var action=style.action||fallbackAction||{},confirm=action.confirm||{},success=action.success||{},failure=action.failure||{};return{id:'native-'+definition.id,kind:'native',nativeId:definition.id,parent:definition.parent||'',title:style.title||definition.title,summary:definition.summary,x:number(style.x,definition.x),y:number(style.y,definition.y),w:number(style.w,definition.w),h:number(style.h,definition.h),baseW:definition.w,baseH:definition.h,background:'#102131',accent:'#2dd4bf',textColor:'#ffffff',titleSize:18,valueSize:22,portrait:clone(style.portrait),actionService:action.service||'',actionData:actionDataText(action.data),actionRequireReady:action.requireReady!==false,actionConfirmEnabled:confirm.enabled===true,actionConfirmTitle:confirm.title||'Balance Rooms?',actionConfirmBody:confirm.body||'Run the configured airflow-balance action now?',actionConfirmLabel:confirm.confirmLabel||'Run balance',actionSuccessEnabled:success.enabled===true,actionSuccessTitle:success.title||'Balance Rooms',actionSuccessBody:success.body||'The balance action was sent to Home Assistant.',actionFailureEnabled:failure.enabled!==false,actionFailureTitle:failure.title||'Balance Rooms unavailable',actionFailureBody:failure.body||''}}
function roomCard(room,index,style){var temp=specParts(room.temp);var hum=specParts(room.humidity);style=style||{};var pos=[[24,94],[275,94],[526,94],[24,313],[275,313],[526,313]][index]||[24+(index%3)*251,94+Math.floor(index/3)*219];return{id:room.id||uid(),kind:'room',parent:'roomsPanel',title:room.label||'Room',entity:temp.entity,attribute:temp.attribute,subEntity:hum.entity,subAttribute:hum.attribute,battery:specParts(room.battery).entity,x:number(style.x,pos[0]),y:number(style.y,pos[1]),w:number(style.w,226),h:number(style.h,208),background:style.background||'#102131',accent:style.accent||'#22c55e',textColor:style.textColor||'#ffffff',titleSize:number(style.titleSize,18),valueSize:number(style.valueSize,52),base:clone(room),portrait:clone(style.portrait)}}
function normalizeAction(value,title){var action=value&&typeof value==='object'?value:{},confirm=action.confirm||{},success=action.success||{},failure=action.failure||{};return{service:action.service||'',data:actionDataText(action.data),confirmEnabled:confirm.enabled===true,confirmTitle:confirm.title||title||'Run action?',confirmBody:confirm.body||'Run this Home Assistant action now?',confirmLabel:confirm.confirmLabel||'Run action',successEnabled:success.enabled===true,successTitle:success.title||title||'Action complete',successBody:success.body||'Home Assistant accepted the action.',failureEnabled:failure.enabled!==false,failureTitle:failure.title||title||'Action failed',failureBody:failure.body||''}}
function normalizeCustom(card,index){var pos=[780,90+index*155],kind=card.type==='text'?'text':card.type==='action'?'action':'display';return{id:card.id||uid(),kind:kind,title:card.title||'New card',entity:card.entity||'',attribute:card.attribute||'',subEntity:card.subEntity||'',subAttribute:card.subAttribute||'',content:card.content||'',action:normalizeAction(card.action,card.title||'Run action'),x:number(card.x,pos[0]),y:number(card.y,pos[1]),w:number(card.w,220),h:number(card.h,132),background:card.background||'#102131',accent:card.accent||(kind==='action'?'#2dd4bf':'#38bdf8'),textColor:card.textColor||'#ffffff',titleSize:number(card.titleSize,18),valueSize:number(card.valueSize,38),portrait:clone(card.portrait)}}
function newCard(kind){var i=draft.cards.length,isAction=kind==='action',isText=kind==='text',title=isAction?'Run action':isText?'Panel note':'Entity value',card={id:uid(),kind:kind,parent:'',title:title,entity:'',attribute:'',subEntity:'',subAttribute:'',content:isText?'Add your message':isAction?'Tap to run':'',action:normalizeAction({},title),x:800,y:90+(i%4)*145,w:220,h:isAction?92:132,background:'#102131',accent:isText?'#a78bfa':isAction?'#2dd4bf':'#38bdf8',textColor:'#ffffff',titleSize:18,valueSize:isText?24:isAction?20:42,portrait:{}};draft.cards.push(card);selectedId=card.id;commit()}
function selected(){return draft.cards.find(function(c){return c.id===selectedId})}function activeBox(card){if(mode==='portrait'&&card.portrait&&card.portrait.x!==undefined)return card.portrait;return card}function parentCard(card){return card.parent?draft.cards.find(function(c){return c.kind==='native'&&c.nativeId===card.parent}):null}function displayBox(card){var box=activeBox(card),parent=mode==='portrait'?null:parentCard(card);if(!parent)return box;var parentBox=activeBox(parent),sx=parentBox.w/parent.baseW,sy=parentBox.h/parent.baseH;return{x:parentBox.x+box.x*sx,y:parentBox.y+box.y*sy,w:box.w*sx,h:box.h*sy}}function ensurePortrait(card){if(!card.portrait||card.portrait.x===undefined)card.portrait={x:32,y:42+draft.cards.indexOf(card)*110,w:Math.max(120,draft.canvas.w-64),h:Math.min(card.h,96)};return card.portrait}function setBox(card,key,value){var box=mode==='portrait'&&draft.canvas.responsive==='custom'?ensurePortrait(card):card;box[key]=Math.round(number(value,box[key]))}
function renderTypes(){$('types').innerHTML=types.map(function(t){return '<button class="type" data-type="'+t.type+'">'+t.label+'<span>'+t.hint+'</span></button>'}).join('')}function values(card){if(card.kind==='text')return card.content||'Add a message';if(card.kind==='action')return card.content||'Tap to run';if(card.kind==='room')return card.entity?'72°':'--';if(card.kind==='native')return '';return card.entity?'72':'--'}function cardHtml(card){var b=displayBox(card),is=card.id===selectedId,isNative=card.kind==='native',sub=isNative?card.summary:(card.kind==='room'?(card.subEntity?'Humidity · '+card.subEntity:'Add humidity binding'):card.kind==='action'?(card.action&&card.action.service?card.action.service:'Choose a service or script'):card.kind==='display'?(card.subEntity||card.attribute||'Home Assistant entity'):'Fixed panel text'),kind=isNative?'Live SVG region':card.kind==='room'?'Imported room':card.kind==='action'?'Action button':card.kind==='display'?'Display card':'Text',layer=card.parent?2:(isNative?1:3);var style='left:'+(b.x/draft.canvas.w*100)+'%;top:'+(b.y/draft.canvas.h*100)+'%;width:'+(b.w/draft.canvas.w*100)+'%;height:'+(b.h/draft.canvas.h*100)+'%;z-index:'+layer+';--card-bg:'+esc(isNative&&card.nativeId==='roomsPanel'?'#071017':card.background)+';--accent:'+esc(card.accent)+';--card-text:'+esc(card.textColor)+';--title-size:'+number(card.titleSize,18)+'px;--value-size:'+number(card.valueSize,38)+'px';return '<article class="card '+(is?'selected ':'')+(isNative?'native-region':'')+(card.kind==='action'?' action-preview':'')+'" data-id="'+esc(card.id)+'" style="'+style+'"><div class="native-card"><div class="accent"></div><div class="card-kind">'+esc(kind)+'</div><div class="card-title">'+esc(card.title||'Untitled')+'</div>'+(isNative?'':'<div class="card-value">'+esc(values(card))+'</div>')+'<div class="card-sub">'+esc(sub)+'</div></div><div class="card-tools">'+(isNative?'':'<button data-move="up" title="Move earlier">↑</button><button data-move="down" title="Move later">↓</button><button data-remove="yes" title="Delete">×</button>')+'</div><i class="resize" data-resize="yes" title="Resize region"></i></article>'}
function renderCanvas(){var preset=presets.find(function(p){return p.id===draft.canvas.preset})||presets[0];var w=mode==='portrait'&&preset.w>preset.h?preset.h:preset.w,h=mode==='portrait'&&preset.w>preset.h?preset.w:preset.h;draft.canvas.w=w;draft.canvas.h=h;var canvas=$('canvas');canvas.style.width='min(100%, '+w+'px)';canvas.style.aspectRatio=w+' / '+h;canvas.innerHTML=draft.cards.length?draft.cards.map(cardHtml).join(''):'<div class="empty"><b>Your panel canvas is ready.</b>Add a display card, action button, or text card from the left.</div>'}
function field(label,key,value,kind){var input;if(kind==='select')input='<select data-field="'+key+'"><option value="auto"'+(value==='auto'?' selected':'')+'>Automatic stack</option><option value="custom"'+(value==='custom'?' selected':'')+'>Custom portrait layout</option></select>';else if(kind==='textarea')input='<textarea data-field="'+key+'">'+esc(value)+'</textarea>';else input='<input data-field="'+key+'" '+(key.indexOf('Entity')>0||key==='entity'?'list="entityChoices"':'')+' value="'+esc(value)+'" '+(kind==='color'?'type="color"':'')+'>';return '<div class="field"><label>'+label+input+'</label></div>'}function check(label,key,value){return '<label class="check"><input type="checkbox" data-field="'+key+'"'+(value?' checked':'')+'><span>'+label+'</span></label>'}function fieldsRow(a,b){return '<div class="field-row">'+a+b+'</div>'}function actionFields(action){action=action||normalizeAction({},'Run action');return '<div class="section">Action</div>'+field('Home Assistant service or script','actionService',action.service)+field('Service data (JSON)','actionData',action.data,'textarea')+'<div class="section">Confirmation modal</div>'+check('Ask before running','actionConfirmEnabled',action.confirmEnabled)+field('Title','actionConfirmTitle',action.confirmTitle)+field('Message','actionConfirmBody',action.confirmBody,'textarea')+field('Confirm button label','actionConfirmLabel',action.confirmLabel)+'<div class="section">Success modal</div>'+check('Show after Home Assistant accepts the action','actionSuccessEnabled',action.successEnabled)+field('Title','actionSuccessTitle',action.successTitle)+field('Message','actionSuccessBody',action.successBody,'textarea')+'<div class="section">Failure modal</div>'+check('Show if Home Assistant returns an error','actionFailureEnabled',action.failureEnabled)+field('Title','actionFailureTitle',action.failureTitle)+field('Message (leave blank for the real error)','actionFailureBody',action.failureBody,'textarea')}
function renderInspector(){var card=selected();if(!card){$('inspector').innerHTML='<div class="inspector-empty">Select a live region, imported card, or new generic card to edit it.</div>';return}var box=activeBox(card),isNative=card.kind==='native',html=field(isNative?'Region title':'Title','title',card.title);if(isNative){html+='<p class="tiny">This imported SVG region keeps its existing controls and values. New generic cards are independent of this HVAC layout.</p>';if(card.nativeId==='btnBalance'){html+=actionFields({service:card.actionService,data:card.actionData,confirmEnabled:card.actionConfirmEnabled,confirmTitle:card.actionConfirmTitle,confirmBody:card.actionConfirmBody,confirmLabel:card.actionConfirmLabel,successEnabled:card.actionSuccessEnabled,successTitle:card.actionSuccessTitle,successBody:card.actionSuccessBody,failureEnabled:card.actionFailureEnabled,failureTitle:card.actionFailureTitle,failureBody:card.actionFailureBody})}}else{if(card.kind==='display'||card.kind==='action'||card.kind==='room')html+=field(card.kind==='action'?'Status entity (optional)':'Primary entity','entity',card.entity)+field('Primary attribute (optional)','attribute',card.attribute);if(card.kind==='display')html+=field('Secondary entity / caption (optional)','subEntity',card.subEntity)+field('Secondary attribute (optional)','subAttribute',card.subAttribute);if(card.kind==='room')html+=field('Humidity entity (optional)','subEntity',card.subEntity)+field('Humidity attribute (optional)','subAttribute',card.subAttribute)+field('Battery entity (optional)','battery',card.battery);if(card.kind==='action')html+=field('Button caption (optional)','content',card.content)+actionFields(card.action);if(card.kind==='text')html+=field('Text content','content',card.content);html+='<div class="section">Card style</div>'+fieldsRow(field('Background','background',card.background,'color'),field('Accent','accent',card.accent,'color'))+field('Text color','textColor',card.textColor,'color')+fieldsRow(field('Title font px','titleSize',card.titleSize),field('Value font px','valueSize',card.valueSize))}html+='<div class="section">'+(mode==='portrait'?'Portrait ':'Landscape ')+'geometry</div>'+fieldsRow(field('X','x',box.x),field('Y','y',box.y))+fieldsRow(field('Width','w',box.w),field('Height','h',box.h));if(mode==='portrait'&&!isNative)html+='<div class="section">Responsive behavior</div>'+field('Portrait layout','responsive',draft.canvas.responsive,'select')+'<p class="tiny">Automatic stacks cards for a useful default. Choose Custom portrait layout to drag and resize this card separately for portrait.</p>';if(!isNative)html+='<div class="card-actions"><button class="secondary" id="duplicate">Duplicate</button><button class="danger" id="delete">Delete</button></div>';html+='<p class="tiny">Downloaded config is explicit and safe: install it as <code>config.json</code>, then restart the panel service to apply it.</p>';$('inspector').innerHTML=html}
function renderPreset(){$('preset').innerHTML=presets.map(function(p){return '<option value="'+p.id+'"'+(draft.canvas.preset===p.id?' selected':'')+'>'+p.name+'</option>'}).join('')}function render(){renderPreset();renderCanvas();renderInspector()}function save(){localStorage.setItem('ha-light-panel-layout-draft-v1',JSON.stringify(draft));$('saved').textContent=draft.cards.length+' native card'+(draft.cards.length===1?'':'s')+' · draft saved locally'}function commit(){save();render()}
function buildDraft(config){sourceConfig=clone(config||{});var panel=sourceConfig.panel||{};var layout=panel.layout||{},fallbackAction=(panel.actions||{}).assist||{};draft.canvas=clone(layout.canvas||draft.canvas);if(!draft.canvas.preset)draft.canvas.preset='frameo';draft.canvas.responsive=draft.canvas.responsive||'auto';var styles=layout.roomCards||{},nativeStyles=layout.nativeCards||{};draft.cards=nativeDefaults.map(function(definition){return nativeCard(definition,nativeStyles[definition.id]||{},definition.id==='btnBalance'?fallbackAction:{})}).concat((panel.rooms||[]).map(function(r,i){return roomCard(r,i,styles[r.id]||{})})).concat((layout.cards||[]).map(normalizeCustom));selectedId=draft.cards[0]?draft.cards[0].id:'';render();save()}
function actionData(value){try{var parsed=JSON.parse(value||'{}');return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{}}catch(_){return {}}}function exportAction(action){action=action||normalizeAction({},'Run action');return{service:action.service||'',data:actionData(action.data),confirm:{enabled:action.confirmEnabled===true,title:action.confirmTitle,body:action.confirmBody,confirmLabel:action.confirmLabel},success:{enabled:action.successEnabled===true,title:action.successTitle,body:action.successBody},failure:{enabled:action.failureEnabled!==false,title:action.failureTitle,body:action.failureBody}}}function exported(){var out=clone(sourceConfig);out.panel=out.panel||{};var old=out.panel.layout||{},roomStyles={},custom=[],nativeCards={};out.panel.rooms=draft.cards.filter(function(c){return c.kind==='room'}).map(function(c){var room=clone(c.base);room.id=c.id;room.label=c.title;room.temp=spec(c.entity,c.attribute);if(c.subEntity)room.humidity=spec(c.subEntity,c.subAttribute);else delete room.humidity;if(c.battery)room.battery=c.battery;else delete room.battery;roomStyles[c.id]={x:c.x,y:c.y,w:c.w,h:c.h,background:c.background,accent:c.accent,textColor:c.textColor,titleSize:number(c.titleSize,18),valueSize:number(c.valueSize,52),portrait:clone(c.portrait||{})};return room});draft.cards.filter(function(c){return c.kind==='native'}).forEach(function(c){var saved={title:c.title,x:c.x,y:c.y,w:c.w,h:c.h};if(c.nativeId==='btnBalance')saved.action={service:c.actionService,data:actionData(c.actionData),requireReady:c.actionRequireReady!==false,confirm:{enabled:c.actionConfirmEnabled===true,title:c.actionConfirmTitle,body:c.actionConfirmBody,confirmLabel:c.actionConfirmLabel},success:{enabled:c.actionSuccessEnabled===true,title:c.actionSuccessTitle,body:c.actionSuccessBody},failure:{enabled:c.actionFailureEnabled!==false,title:c.actionFailureTitle,body:c.actionFailureBody}};nativeCards[c.nativeId]=saved});draft.cards.filter(function(c){return c.kind!=='room'&&c.kind!=='native'}).forEach(function(c){custom.push({id:c.id,type:c.kind,title:c.title,entity:c.entity,attribute:c.attribute,subEntity:c.subEntity,subAttribute:c.subAttribute,content:c.content,action:c.kind==='action'?exportAction(c.action):undefined,x:c.x,y:c.y,w:c.w,h:c.h,background:c.background,accent:c.accent,textColor:c.textColor,titleSize:number(c.titleSize,18),valueSize:number(c.valueSize,38),portrait:clone(c.portrait||{})})});out.panel.layout=Object.assign({},old,{version:4,canvas:clone(draft.canvas),nativeCards:nativeCards,roomCards:roomStyles,cards:custom});return out}
function copyText(text){if(navigator.clipboard&&navigator.clipboard.writeText)return navigator.clipboard.writeText(text);window.prompt('Copy this configuration:',text);return Promise.resolve()}async function loadRemote(){try{var r=await fetch('/builder/layout',{cache:'no-store'}),p=await r.json();if(!p.ok)throw new Error(p.error||'Could not load panel config');buildDraft(p.config);$('saved').textContent=draft.cards.length+' current panel card'+(draft.cards.length===1?'':'s')+' loaded';}catch(e){$('saved').textContent='Could not load current panel · your local draft remains';}}
function renderEntityChoices(){$('entityChoices').innerHTML=entityChoices.map(function(x){return '<option value="'+esc(x.id)+'">'+esc(x.name||x.id)+'</option>'}).join('')}async function loadEntities(){try{var r=await fetch('/builder/entities',{cache:'no-store'}),p=await r.json();if(!p.ok)throw new Error();entityChoices=p.entities||[];renderEntityChoices();}catch(_){}}
$('types').addEventListener('click',function(e){var t=e.target.closest('[data-type]');if(t)newCard(t.dataset.type)});$('canvas').addEventListener('click',function(e){var node=e.target.closest('.card');if(!node)return;var card=draft.cards.find(function(c){return c.id===node.dataset.id});if(!card)return;var action=e.target.closest('[data-remove],[data-move]');var index=draft.cards.indexOf(card);if(action&&action.dataset.remove&&card.kind!=='native'){draft.cards.splice(index,1);selectedId=draft.cards[0]?draft.cards[0].id:'';commit();return}if(action&&action.dataset.move&&card.kind!=='native'){var target=action.dataset.move==='up'?index-1:index+1;if(target>=0&&target<draft.cards.length){draft.cards.splice(index,1);draft.cards.splice(target,0,card);commit()}return}selectedId=card.id;render()});$('canvas').addEventListener('pointerdown',function(e){var node=e.target.closest('.card');if(!node||e.target.closest('[data-move],[data-remove]'))return;var card=draft.cards.find(function(c){return c.id===node.dataset.id});if(!card)return;selectedId=card.id;var b=activeBox(card),parent=parentCard(card),rect=$('canvas').getBoundingClientRect(),parentX=parent?parent.w/parent.baseW:1,parentY=parent?parent.h/parent.baseH:1;drag={card:card,resize:Boolean(e.target.closest('[data-resize]')),startX:e.clientX,startY:e.clientY,x:b.x,y:b.y,w:b.w,h:b.h,scaleX:draft.canvas.w/rect.width/parentX,scaleY:draft.canvas.h/rect.height/parentY};node.setPointerCapture(e.pointerId);e.preventDefault()});$('canvas').addEventListener('pointermove',function(e){if(!drag)return;var dx=(e.clientX-drag.startX)*drag.scaleX,dy=(e.clientY-drag.startY)*drag.scaleY;if(mode==='portrait'&&draft.canvas.responsive==='auto'&&drag.card.kind!=='native')draft.canvas.responsive='custom';var box=mode==='portrait'?ensurePortrait(drag.card):drag.card;if(drag.resize){box.w=Math.max(70,Math.round(drag.w+dx));box.h=Math.max(48,Math.round(drag.h+dy))}else{box.x=Math.max(0,Math.round(drag.x+dx));box.y=Math.max(0,Math.round(drag.y+dy))}renderCanvas();renderInspector()});$('canvas').addEventListener('pointerup',function(){if(drag){drag=null;save()}});$('inspector').addEventListener('input',function(e){var card=selected(),key=e.target.dataset.field,value=e.target.type==='checkbox'?e.target.checked:e.target.value;if(!card||!key)return;if(key==='responsive'){draft.canvas.responsive=value;if(value==='custom')ensurePortrait(card)}else if(['x','y','w','h'].indexOf(key)>=0)setBox(card,key,value);else if(card.kind==='action'&&key.indexOf('action')===0){var map={actionService:'service',actionData:'data',actionConfirmEnabled:'confirmEnabled',actionConfirmTitle:'confirmTitle',actionConfirmBody:'confirmBody',actionConfirmLabel:'confirmLabel',actionSuccessEnabled:'successEnabled',actionSuccessTitle:'successTitle',actionSuccessBody:'successBody',actionFailureEnabled:'failureEnabled',actionFailureTitle:'failureTitle',actionFailureBody:'failureBody'};card.action=card.action||normalizeAction({},card.title);card.action[map[key]]=value}else card[key]=value;commit()});$('inspector').addEventListener('click',function(e){var card=selected();if(!card||card.kind==='native')return;if(e.target.id==='delete'){draft.cards=draft.cards.filter(function(c){return c.id!==card.id});selectedId=draft.cards[0]?draft.cards[0].id:'';commit()}if(e.target.id==='duplicate'){var next=clone(card);next.id=uid();next.parent='';next.x+=18;next.y+=18;draft.cards.splice(draft.cards.indexOf(card)+1,0,next);selectedId=next.id;commit()}});$('preset').onchange=function(){draft.canvas.preset=this.value;commit()};document.querySelectorAll('[data-mode]').forEach(function(b){b.onclick=function(){mode=b.dataset.mode;document.querySelectorAll('[data-mode]').forEach(function(x){x.classList.toggle('active',x===b)});render()}});$('reload').onclick=function(){loadRemote()};$('copy').onclick=function(){copyText(JSON.stringify(exported(),null,2)+'\n').then(function(){$('saved').textContent='Panel config copied to clipboard'})};$('download').onclick=function(){var blob=new Blob([JSON.stringify(exported(),null,2)+'\n'],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='ha-light-panel.config.json';a.click();setTimeout(function(){URL.revokeObjectURL(a.href)},0);$('saved').textContent='Panel config downloaded'};renderTypes();renderPreset();render();loadRemote();loadEntities();
})();</script></body></html>`;
}

// Optional settings page, mounted at /hvac-settings and reached from the
// Settings button on the main panel. Everything on it is driven by
// `panel.settings` in the config: leave that block out (or leave its entities
// blank) and the button disappears, the route 404s, and nothing else changes.
// True when at least one control on the settings page has an entity behind it.
function settingsPageEnabled() {
  const settings = PANEL.settings || {};
  const maintenance = (settings.maintenance || {}).entity;
  const humidity = (settings.humidityCooling || {}).entity;
  const season = settings.seasonalMode || {};
  const seasonReady = Boolean(season.entity) && Array.isArray(season.options) && season.options.length > 0;
  return Boolean(maintenance) || Boolean(humidity) || seasonReady;
}

function hvacSettingsHtml(ib = '') {
  const settings = PANEL.settings || {};
  const title = settings.title || 'HVAC Settings';

  const maintenance = settings.maintenance || {};
  const maintenanceRow = maintenance.entity
    ? `
    <div id="maintenanceRow" class="row maintenance">
      <div class="label">${escapeHtml(maintenance.label || 'Maintenance Mode')}</div>
      <div class="maintenance-banner">${escapeHtml(maintenance.banner || '')}</div>
      <p class="hint">${escapeHtml(maintenance.hint || '')}</p>
      <div class="toggle-row">
        <button id="maintenanceToggle" class="toggle-switch warn" type="button" role="switch" aria-checked="false">
          <span class="toggle-knob"></span>
        </button>
        <span id="maintenanceStatus" class="toggle-status">--</span>
      </div>
    </div>
`
    : '';

  // Both confirmation checklists travel to the client as data so the copy
  // stays in config next to the entity it guards.
  const maintenanceCopy = {
    on: {
      title: (maintenance.on || {}).title || 'Turn on maintenance mode?',
      lead: (maintenance.on || {}).lead || '',
      confirmLabel: (maintenance.on || {}).confirmLabel || 'I Understand',
      steps: Array.isArray((maintenance.on || {}).steps) ? maintenance.on.steps : []
    },
    off: {
      title: (maintenance.off || {}).title || 'End maintenance mode?',
      lead: (maintenance.off || {}).lead || '',
      confirmLabel: (maintenance.off || {}).confirmLabel || 'I Understand',
      steps: Array.isArray((maintenance.off || {}).steps) ? maintenance.off.steps : []
    },
    onStatus: maintenance.onStatus || 'On \u2014 HVAC held',
    offStatus: maintenance.offStatus || 'Off'
  };

  const maintenanceModal = maintenance.entity
    ? `
  <div id="maintenanceModal" class="modal-backdrop hidden">
    <div class="modal">
      <h2 id="maintenanceModalTitle">Maintenance mode</h2>
      <div id="maintenanceModalBody" class="modal-body"></div>
      <div class="modal-actions">
        <button id="maintenanceModalCancel" class="modal-btn cancel" type="button">Cancel</button>
        <button id="maintenanceModalConfirm" class="modal-btn confirm warn" type="button">I Understand</button>
      </div>
    </div>
  </div>
`
    : '';

  const humidity = settings.humidityCooling || {};
  const humidityRow = humidity.entity
    ? `
    <div class="row">
      <div class="label">${escapeHtml(humidity.label || 'Humidity-Biased Cooling')}</div>
      <p class="hint">${escapeHtml(humidity.hint || '')}</p>
      <div class="toggle-row">
        <button id="humidityToggle" class="toggle-switch" type="button" role="switch" aria-checked="false">
          <span class="toggle-knob"></span>
        </button>
        <span id="humidityStatus" class="toggle-status">--</span>
      </div>
    </div>
`
    : '';

  const season = settings.seasonalMode || {};
  const seasonOptions = Array.isArray(season.options) ? season.options : [];
  const seasonRow = season.entity && seasonOptions.length
    ? `
    <div class="row">
      <div class="label">${escapeHtml(season.label || 'Seasonal Mode')}</div>
      <p class="hint">${escapeHtml(season.hint || '')}</p>
      <div id="seasonStatus" class="season-status">Current mode: --</div>
      <div id="furnaceGuardStatus" class="season-status" style="margin-top:-8px"></div>
      <div class="season-grid">
${seasonOptions.map(option => `        <button class="season-card" type="button" data-mode="${escapeHtml(option.value)}">
          <span class="season-icon">${escapeHtml(option.icon || '')}</span>
          <span class="season-name">${escapeHtml(option.label || option.value)}</span>
          <span class="season-tag" style="visibility:hidden">Active</span>
        </button>`).join('\n')}
      </div>
    </div>
`
    : '';

  const checklists = {};
  for (const option of seasonOptions) {
    checklists[option.value] = {
      title: option.title || `Switch to ${option.label || option.value}?`,
      intro: option.intro || 'Before switching, go around the house and:',
      confirmLabel: option.confirmLabel || 'I Understand',
      steps: Array.isArray(option.steps) ? option.steps : []
    };
  }
  const fallbackSeason = seasonOptions.length ? seasonOptions[0].value : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <title>${escapeHtml(title)}</title>
  ${ingressHeadScript(ib)}
  <style>
    html, body {
      margin: 0;
      min-height: 100%;
      background: #071017;
      color: #f8fafc;
      font-family: Inter, Roboto, Arial, sans-serif;
    }
    main {
      width: min(900px, calc(100vw - 32px));
      margin: 0 auto;
      padding: 20px 16px 40px;
    }
    .page-header {
      display: flex;
      align-items: center;
      margin-bottom: 24px;
    }
    .page-header button {
      margin-right: 16px;
    }
    h1 {
      margin: 0;
      font-size: 30px;
    }
    button.back {
      display: inline-block;
      border: 0;
      border-radius: 8px;
      background: rgba(255,255,255,0.08);
      color: #fff;
      font-size: 15px;
      font-weight: 900;
      padding: 13px 20px;
      cursor: pointer;
    }
    .row {
      padding: 20px;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 12px;
      background: #0f1d29;
      margin-bottom: 20px;
    }
    .label {
      font-size: 18px;
      font-weight: 850;
      margin-bottom: 6px;
    }
    .hint {
      color: rgba(248,250,252,0.62);
      font-size: 14px;
      line-height: 1.5;
      margin: 0 0 16px;
    }
    .toggle-row {
      display: flex;
      align-items: center;
    }
    .toggle-switch {
      width: 64px;
      height: 36px;
      border-radius: 18px;
      border: 0;
      padding: 3px;
      background: #334155;
      cursor: pointer;
      display: flex;
      align-items: center;
      transition: background 0.15s ease;
      flex-shrink: 0;
    }
    .toggle-switch.on {
      background: #0f766e;
      justify-content: flex-end;
    }
    .toggle-switch.on.warn {
      background: #a16207;
    }
    .row.maintenance.active {
      border-color: #facc15;
      background: #2a2109;
    }
    .row.maintenance.active .label {
      color: #facc15;
    }
    .maintenance-banner {
      display: none;
      margin-bottom: 14px;
      padding: 12px 14px;
      border-radius: 10px;
      background: rgba(250,204,21,0.14);
      border: 1px solid rgba(250,204,21,0.45);
      color: #fde68a;
      font-size: 14px;
      font-weight: 800;
      line-height: 1.5;
    }
    .row.maintenance.active .maintenance-banner {
      display: block;
    }
    .toggle-knob {
      width: 30px;
      height: 30px;
      border-radius: 50%;
      background: #fff;
      display: block;
    }
    .toggle-status {
      margin-left: 14px;
      font-size: 16px;
      font-weight: 800;
    }
    .season-status {
      font-size: 15px;
      font-weight: 800;
      color: rgba(248,250,252,0.72);
      margin-bottom: 14px;
    }
    .season-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    .season-card {
      border-radius: 10px;
      border: 2px solid rgba(255,255,255,0.12);
      background: #102131;
      color: #fff;
      padding: 22px 14px;
      text-align: center;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .season-card.active {
      border-color: #38bdf8;
      background: #0c2a3c;
    }
    .season-icon {
      font-size: 36px;
      line-height: 1;
    }
    .season-name {
      font-size: 18px;
      font-weight: 850;
    }
    .season-tag {
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      color: #38bdf8;
      letter-spacing: 0.04em;
    }
    .modal-backdrop {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.62);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 20;
    }
    .modal-backdrop.hidden { display: none; }
    .modal {
      width: min(520px, 100%);
      background: #0f1d29;
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 14px;
      padding: 26px;
    }
    .modal h2 {
      margin: 0 0 14px;
      font-size: 22px;
    }
    .modal-body {
      font-size: 15px;
      line-height: 1.7;
      color: rgba(248,250,252,0.86);
      margin-bottom: 22px;
    }
    .modal-body ol {
      margin: 10px 0 0;
      padding-left: 22px;
    }
    .modal-actions {
      display: flex;
      gap: 12px;
    }
    .modal-btn {
      flex: 1;
      border: 0;
      border-radius: 8px;
      padding: 15px 12px;
      font-size: 15px;
      font-weight: 900;
      cursor: pointer;
    }
    .modal-btn.cancel {
      background: rgba(255,255,255,0.1);
      color: #fff;
    }
    .modal-btn.confirm {
      background: #38bdf8;
      color: #03111c;
    }
    .modal-btn.confirm.warn {
      background: #facc15;
      color: #291f02;
    }
  </style>
</head>
<body>
  <main>
    <div class="page-header">
      <button class="back" type="button" onclick="history.length > 1 ? history.back() : (window.location.href = (window.IB || '') + '/')">&#8592; Back</button>
      <h1>${escapeHtml(title)}</h1>
    </div>
${maintenanceRow}${humidityRow}${seasonRow}
  </main>
${maintenanceModal}
  <div id="seasonModal" class="modal-backdrop hidden">
    <div class="modal">
      <h2 id="seasonModalTitle">Switch mode?</h2>
      <div id="seasonModalBody" class="modal-body"></div>
      <div class="modal-actions">
        <button id="seasonModalCancel" class="modal-btn cancel" type="button">Cancel</button>
        <button id="seasonModalConfirm" class="modal-btn confirm" type="button">I Understand</button>
      </div>
    </div>
  </div>

  <script>
    const CHECKLISTS = ${JSON.stringify(checklists)};
    const SEASON_FALLBACK = ${JSON.stringify(fallbackSeason)};
    const MAINTENANCE = ${JSON.stringify(maintenanceCopy)};

    const maintenanceRow = document.getElementById('maintenanceRow');
    const maintenanceToggle = document.getElementById('maintenanceToggle');
    const maintenanceStatus = document.getElementById('maintenanceStatus');
    const maintenanceModal = document.getElementById('maintenanceModal');
    const maintenanceModalTitle = document.getElementById('maintenanceModalTitle');
    const maintenanceModalBody = document.getElementById('maintenanceModalBody');
    const maintenanceModalCancel = document.getElementById('maintenanceModalCancel');
    const maintenanceModalConfirm = document.getElementById('maintenanceModalConfirm');

    const humidityToggle = document.getElementById('humidityToggle');
    const humidityStatus = document.getElementById('humidityStatus');
    const seasonStatus = document.getElementById('seasonStatus');
    const furnaceGuardStatus = document.getElementById('furnaceGuardStatus');
    const seasonButtons = Array.from(document.querySelectorAll('.season-card'));
    const seasonModal = document.getElementById('seasonModal');
    const seasonModalTitle = document.getElementById('seasonModalTitle');
    const seasonModalBody = document.getElementById('seasonModalBody');
    const seasonModalCancel = document.getElementById('seasonModalCancel');
    const seasonModalConfirm = document.getElementById('seasonModalConfirm');

    let pendingMode = null;
    let latestSettings = null;

    async function refresh() {
      try {
        const response = await fetch('/state', { cache: 'no-store' });
        const data = await response.json();
        applySettings(data.settings || {});
      } catch (error) {
        // Leave the last known display up; the main dashboard already
        // surfaces connection problems, this page just re-tries silently.
      }
    }

    function applySettings(settings) {
      latestSettings = settings;

      if (maintenanceToggle) {
        const maintenanceOn = Boolean(settings.maintenanceMode);
        if (maintenanceRow) maintenanceRow.classList.toggle('active', maintenanceOn);
        maintenanceToggle.classList.toggle('on', maintenanceOn);
        maintenanceToggle.setAttribute('aria-checked', String(maintenanceOn));
        if (maintenanceStatus) {
          maintenanceStatus.textContent = maintenanceOn ? MAINTENANCE.onStatus : MAINTENANCE.offStatus;
        }
      }

      if (humidityToggle) {
        const humidityOn = Boolean(settings.humidityCoolingEnabled);
        humidityToggle.classList.toggle('on', humidityOn);
        humidityToggle.setAttribute('aria-checked', String(humidityOn));
        if (humidityStatus) humidityStatus.textContent = humidityOn ? 'On' : 'Off';
      }

      if (!seasonButtons.length) return;
      const known = seasonButtons.map(btn => btn.dataset.mode);
      const mode = known.includes(settings.seasonalMode) ? settings.seasonalMode : SEASON_FALLBACK;
      if (seasonStatus) seasonStatus.textContent = 'Current mode: ' + mode;
      if (furnaceGuardStatus) {
        if (settings.furnaceGuardActive === null || settings.furnaceGuardActive === undefined) {
          furnaceGuardStatus.textContent = '';
        } else {
          furnaceGuardStatus.textContent = settings.furnaceGuardActive
            ? 'Furnace guard: engaged \u2014 furnace calls are being held back'
            : 'Furnace guard: not engaged \u2014 furnace is available as normal';
          furnaceGuardStatus.style.color = settings.furnaceGuardActive ? '#fbbf24' : 'rgba(248,250,252,0.55)';
        }
      }
      seasonButtons.forEach(btn => {
        const active = btn.dataset.mode === mode;
        btn.classList.toggle('active', active);
        const tag = btn.querySelector('.season-tag');
        if (tag) tag.style.visibility = active ? 'visible' : 'hidden';
      });
    }

    async function postAction(name, options = {}) {
      const response = await fetch('/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, ...options })
      });
      if (!response.ok) throw new Error('Action failed');
      await refresh();
    }

    if (humidityToggle) {
      humidityToggle.addEventListener('click', () => {
        postAction('humidityCoolingToggle').catch(() => {});
      });
    }

    let pendingMaintenance = null;

    function openMaintenanceModal(enable) {
      const info = MAINTENANCE[enable ? 'on' : 'off'];
      pendingMaintenance = enable;
      maintenanceModalTitle.textContent = info.title;
      maintenanceModalBody.innerHTML = info.steps && info.steps.length
        ? info.lead + '<ol>' + info.steps.map(step => '<li>' + step + '</li>').join('') + '</ol>'
        : info.lead;
      maintenanceModalConfirm.textContent = info.confirmLabel;
      maintenanceModal.classList.remove('hidden');
    }

    function closeMaintenanceModal() {
      pendingMaintenance = null;
      maintenanceModal.classList.add('hidden');
    }

    if (maintenanceToggle && maintenanceModal) {
      maintenanceToggle.addEventListener('click', () => {
        openMaintenanceModal(!(latestSettings && latestSettings.maintenanceMode));
      });
      maintenanceModalCancel.addEventListener('click', closeMaintenanceModal);
      maintenanceModal.addEventListener('click', event => {
        if (event.target === maintenanceModal) closeMaintenanceModal();
      });
      maintenanceModalConfirm.addEventListener('click', () => {
        if (pendingMaintenance === null) return;
        const enabled = pendingMaintenance;
        maintenanceModalConfirm.disabled = true;
        postAction('maintenanceModeSet', { enabled })
          .catch(() => {})
          .finally(() => {
            maintenanceModalConfirm.disabled = false;
            closeMaintenanceModal();
          });
      });
    }

    function openSeasonModal(mode) {
      const info = CHECKLISTS[mode];
      if (!info) return;
      pendingMode = mode;
      seasonModalTitle.textContent = info.title;
      seasonModalBody.innerHTML = info.steps && info.steps.length
        ? info.intro + '<ol>' + info.steps.map(step => '<li>' + step + '</li>').join('') + '</ol>'
        : info.intro;
      seasonModalConfirm.textContent = info.confirmLabel;
      seasonModal.classList.remove('hidden');
    }

    function closeSeasonModal() {
      pendingMode = null;
      seasonModal.classList.add('hidden');
    }

    seasonButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (latestSettings && latestSettings.seasonalMode === mode) return;
        openSeasonModal(mode);
      });
    });

    seasonModalCancel.addEventListener('click', closeSeasonModal);
    seasonModal.addEventListener('click', event => {
      if (event.target === seasonModal) closeSeasonModal();
    });
    seasonModalConfirm.addEventListener('click', () => {
      if (!pendingMode) return;
      const mode = pendingMode;
      seasonModalConfirm.disabled = true;
      postAction('seasonModeSet', { mode })
        .catch(() => {})
        .finally(() => {
          seasonModalConfirm.disabled = false;
          closeSeasonModal();
        });
    });

    refresh();
    setInterval(refresh, 3000);
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

function clipsHtml(slug, ib = '') {
  const camera = cameraConfig(slug);
  if (!camera) return null;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
  <title>${escapeHtml(camera.label)} Clips</title>
  ${ingressHeadScript(ib)}
  <style>
    html, body {
      margin: 0;
      min-height: 100%;
      background: #071017;
      color: #f8fafc;
      font-family: Inter, Roboto, Arial, sans-serif;
    }
    header {
      position: sticky;
      top: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 18px 24px;
      background: rgba(7,16,23,0.96);
      border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    h1 {
      margin: 0;
      font-size: 28px;
      letter-spacing: 0;
    }
    button {
      border: 0;
      border-radius: 8px;
      padding: 13px 18px;
      background: #334155;
      color: #fff;
      font-size: 17px;
      font-weight: 850;
    }
    main {
      padding: 18px 24px 30px;
    }
    .status {
      margin-bottom: 14px;
      color: rgba(248,250,252,0.74);
      font-weight: 750;
    }
    .clip {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 104px;
      gap: 12px;
      align-items: center;
      margin-bottom: 12px;
      padding: 16px;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 8px;
      background: #0f1d29;
    }
    .name {
      font-size: 20px;
      font-weight: 850;
    }
    .meta {
      margin-top: 6px;
      color: rgba(248,250,252,0.7);
      font-size: 14px;
      font-weight: 700;
    }
    a {
      color: inherit;
      text-decoration: none;
    }
    .watch {
      text-align: center;
      border-radius: 8px;
      padding: 13px 0;
      background: #4f46e5;
      font-weight: 850;
    }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(camera.label)} Clips</h1>
    <button onclick="location.href=(window.IB || '') + '/cameras'">Cameras</button>
  </header>
  <main>
    <div id="status" class="status">Loading clips</div>
    <div id="clips"></div>
  </main>
  <script>
    function label(clip, index) {
      return clip.created_at || clip.time || clip.id || 'Clip ' + (index + 1);
    }
    function meta(clip) {
      const bits = [];
      if (clip.camera) bits.push(clip.camera);
      if (clip.duration) bits.push(clip.duration + 's');
      if (clip.size) bits.push(clip.size);
      return bits.join(' | ');
    }
    async function loadClips() {
      try {
        const response = await fetch('/clips/${encodeURIComponent(slug)}/state', { cache: 'no-store' });
        const data = await response.json();
        document.getElementById('status').textContent = (data.count || 0) + ' local clips in the last 24 hours';
        const root = document.getElementById('clips');
        root.innerHTML = '';
        if (!data.clips || !data.clips.length) {
          root.innerHTML = '<div class="clip"><div><div class="name">No clips found</div><div class="meta">Local Sync Module has no recent clips for this camera.</div></div></div>';
          return;
        }
        data.clips.forEach((clip, index) => {
          const id = encodeURIComponent(clip.id || clip.clip_id || clip.video_id || index);
          const row = document.createElement('div');
          row.className = 'clip';
          row.innerHTML =
            '<div><div class="name">' + label(clip, index) + '</div><div class="meta">' + meta(clip) + '</div></div>' +
            '<a class="watch" href="${ib}/clip/${encodeURIComponent(slug)}/' + id + '.mp4">Watch</a>';
          root.appendChild(row);
        });
      } catch (error) {
        document.getElementById('status').textContent = 'Could not load clips';
      }
    }
    loadClips();
  </script>
${frameoDeviceBootstrapScript()}
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = parseRequestUrl(req);
  if (!url) {
    send(res, 400, { 'content-type': 'text/plain; charset=utf-8' }, 'bad request');
    return;
  }

  // Prefix the browser sees when this panel is mounted behind a reverse proxy.
  const ingressBase = String(req.headers['x-ingress-path'] || '').replace(/\/+$/, '');

  try {
    if (req.method === 'GET' && url.pathname === '/') {
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, clientHtml(ingressBase));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/builder') {
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, panelLayoutBuilderHtml(ingressBase));
      return;
    }

    // The editor reads the actual user-authored config rather than the merged
    // reference defaults used by the runtime. It is intentionally read-only:
    // a browser can export a reviewed config file, but cannot overwrite a
    // panel service configuration merely by opening a page.
    if (req.method === 'GET' && url.pathname === '/builder/layout') {
      // A service with no config file is still rendering DEFAULT_CONFIG. In
      // that case expose the effective config so the canvas accurately starts
      // with the cards the owner can currently see.
      const editorConfig = Object.keys(FILE_CONFIG).length ? FILE_CONFIG : CONFIG;
      sendJson(res, 200, { ok: true, config: editorConfig });
      return;
    }

    // The builder only needs a small, safe slice of HA state: entity IDs and
    // friendly names for autocomplete. It does not read or write dashboards.
    if (req.method === 'GET' && url.pathname === '/builder/entities') {
      try {
        const states = await haFetch('/api/states');
        const entities = (states || []).map(item => ({
          id: item.entity_id,
          name: String(item.attributes?.friendly_name || item.entity_id)
        })).sort((left, right) => left.id.localeCompare(right.id));
        sendJson(res, 200, { ok: true, entities });
      } catch (error) {
        // A missing token should not turn an otherwise useful local composer
        // into a failed page, or mark the panel health endpoint unhealthy.
        sendJson(res, 200, { ok: false, entities: [], error: error.message });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/hvac-settings') {
      if (!settingsPageEnabled()) {
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'settings page is not configured');
        return;
      }
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, hvacSettingsHtml(ingressBase));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/cameras') {
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, cameraDashboardHtml(ingressBase));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mic-test') {
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, micTestHtml(ingressBase));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/plain-test') {
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, plainTestHtml(ingressBase));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/cameras/state') {
      await pollStates();
      sendJson(res, 200, camerasState());
      return;
    }

    if (blinkOpsEnabled() && url.pathname.startsWith('/cameras/blink-')) {
      if (req.method === 'GET' && url.pathname === '/cameras/blink-token-status') {
        sendJson(res, 200, { proxy: await blinkProxyStatus() });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/cameras/blink-proxy-restart') {
        try {
          sendJson(res, 200, await restartBlinkProxyAndWait(30000));
        } catch (error) {
          sendJson(res, 200, { ok: false, error: error.message });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/cameras/blink-proxy-auto-restart') {
        try {
          sendJson(res, 200, await autoRestartBlinkProxyIfStale());
        } catch (error) {
          sendJson(res, 200, { stale: true, restarted: false, error: error.message });
        }
        return;
      }
    }

    if (req.method === 'GET' && (
      url.pathname.startsWith('/api/blink_liveview_proxy/') ||
      url.pathname.startsWith('/api/camera_proxy/') ||
      url.pathname.startsWith('/local/blink-liveview-proxy/')
    )) {
      const proxyPath = blinkStaticAliasPath(url.pathname);
      await proxyHaResponse(req, res, `${proxyPath}${url.search}`, {
        cacheControl: proxyPath.startsWith('/api/blink_liveview_proxy/static/') ? 'public, max-age=3600' : 'no-store'
      });
      return;
    }

    const cameraSnapshotMatch = url.pathname.match(/^\/camera\/([^/]+)\/snapshot\.jpg$/);
    if (req.method === 'GET' && cameraSnapshotMatch) {
      const snapshot = await fetchCameraSnapshot(decodeURIComponent(cameraSnapshotMatch[1]));
      send(res, 200, {
        'content-type': snapshot.contentType,
        'cache-control': 'private, max-age=300'
      }, snapshot.buffer);
      return;
    }

    const cameraRefreshMatch = url.pathname.match(/^\/camera\/([^/]+)\/snapshot-refresh$/);
    if (req.method === 'POST' && cameraRefreshMatch) {
      const camera = await refreshCameraSnapshot(decodeURIComponent(cameraRefreshMatch[1]));
      sendJson(res, 200, camera);
      return;
    }

    const cameraMotionMatch = url.pathname.match(/^\/camera\/([^/]+)\/motion-toggle$/);
    if (req.method === 'POST' && cameraMotionMatch) {
      const camera = await toggleCameraMotion(decodeURIComponent(cameraMotionMatch[1]));
      sendJson(res, 200, camera);
      return;
    }

    const liveMatch = url.pathname.match(/^\/live\/([^/]+)$/);
    if (req.method === 'GET' && liveMatch) {
      await pollStates();
      const body = liveHtml(decodeURIComponent(liveMatch[1]), ingressBase);
      if (!body) {
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'unknown camera');
        return;
      }
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, body);
      return;
    }

    const liveTokenMatch = url.pathname.match(/^\/live\/([^/]+)\/token$/);
    if (req.method === 'GET' && liveTokenMatch) {
      const slug = decodeURIComponent(liveTokenMatch[1]);
      const camera = cameraConfig(slug);
      if (!camera) {
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'unknown camera');
        return;
      }
      sendJson(res, 200, await liveViewToken(camera));
      return;
    }

    const livePlayerMatch = url.pathname.match(/^\/live\/([^/]+)\/player$/);
    if (req.method === 'GET' && livePlayerMatch) {
      const slug = decodeURIComponent(livePlayerMatch[1]);
      if (!cameraConfig(slug)) {
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'unknown camera');
        return;
      }
      const query = url.search || '';
      await proxyHaResponse(req, res, `/api/blink_liveview_proxy/cameras/${encodeURIComponent(slug)}/player${query}`, {
        rewriteHtml: true,
        cacheControl: 'no-store'
      });
      return;
    }

    const clipsStateMatch = url.pathname.match(/^\/clips\/([^/]+)\/state$/);
    if (req.method === 'GET' && clipsStateMatch) {
      const payload = await clipsForCamera(decodeURIComponent(clipsStateMatch[1]));
      sendJson(res, 200, payload);
      return;
    }

    const clipVideoMatch = url.pathname.match(/^\/clip\/([^/]+)\/(.+)\.mp4$/);
    if (req.method === 'GET' && clipVideoMatch) {
      const slug = decodeURIComponent(clipVideoMatch[1]);
      if (!cameraConfig(slug)) {
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'unknown camera');
        return;
      }
      const clipId = decodeURIComponent(clipVideoMatch[2]);
      // Proxied rather than buffered: a clip used to be read fully into memory
      // and served as a flat 200, which broke seeking on every player.
      await proxyHaResponse(
        req,
        res,
        `/api/blink_liveview_proxy/clips/${encodeURIComponent(clipId)}.mp4?camera=${encodeURIComponent(slug)}&hours=24&limit=100`,
        { cacheControl: 'private, max-age=3600' }
      );
      return;
    }

    const clipsPageMatch = url.pathname.match(/^\/clips\/([^/]+)$/);
    if (req.method === 'GET' && clipsPageMatch) {
      const body = clipsHtml(decodeURIComponent(clipsPageMatch[1]), ingressBase);
      if (!body) {
        send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'unknown camera');
        return;
      }
      send(res, 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }, body);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/state') {
      // The SVG shell remains useful while HA is starting, a token is being
      // repaired, or an adopted systemd install has not been configured yet.
      // Return a degraded state instead of turning each browser poll into a
      // 500/reconnect loop.
      await pollStates().catch(error => { lastError = error.message; });
      sendJson(res, 200, dashboardState());
      return;
    }

    if (req.method === 'POST' && url.pathname === '/action') {
      const payload = await readJson(req);
      await callAction(String(payload.name || ''), payload);
      await pollStates(true).catch(() => {});
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/update') {
      const update = requestManagedUpdate(req);
      sendJson(res, 202, {
        ok: true,
        message: 'Update requested. The panel may be unavailable while the service restarts.',
        update
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, lastError ? 503 : 200, {
        service: 'ha_light_panel',
        name: 'HA Light Panel',
        version: PACKAGE_VERSION,
        ok: !lastError,
        haUrl: haBaseUrl(),
        lastPollAt,
        lastError,
        pollMs: POLL_MS,
        update: updateSupport(),
        install: installInfo()
      });
      return;
    }

    send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found');
  } catch (error) {
    const status = error.statusCode || 500;
    // Only server-side faults belong in /health; a bad client request should
    // not make the panel report itself unhealthy.
    if (status >= 500) lastError = error.message;
    // A proxied stream may already have flushed its head. Writing a second set
    // of headers throws ERR_HTTP_HEADERS_SENT from inside this handler, which
    // would be an uncaught rejection, so drop the connection instead.
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendJson(res, status, { ok: false, error: error.message });
  }
});

server.on('upgrade', (req, socket, head) => {
  const url = parseRequestUrl(req);
  if (!url) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (url.pathname.startsWith('/api/blink_liveview_proxy/')) {
    proxyHaWebSocket(req, socket, head, `${url.pathname}${url.search}`);
    return;
  }
  socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  socket.destroy();
});

let shuttingDown = false;
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close(() => process.exit(0));
  if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
  setTimeout(() => {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    process.exit(0);
  }, 2500).unref();
}

server.listen(PORT, HOST, () => {
  console.log(`Frameo SVG dashboard listening on http://${HOST}:${PORT}/`);
  console.log(`Home Assistant: ${haBaseUrl()}`);
});

pollStates(true).catch(error => {
  console.error(`Initial HA poll failed: ${error.message}`);
});
