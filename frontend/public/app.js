// Core Map configs based on data README
const MAP_CONFIGS = {
    AmbroseValley: { scale: 900, originX: -370, originZ: -473, image: 'AmbroseValley_Minimap.png' },
    GrandRift: { scale: 581, originX: -290, originZ: -290, image: 'GrandRift_Minimap.png' },
    Lockdown: { scale: 1000, originX: -500, originZ: -500, image: 'Lockdown_Minimap.jpg' }
};

let map = null;
let currentMapConfig = null;
let imageOverlay = null;

// Map layers
let pathLayerGroup = null;
let eventLayerGroup = null;

// Raw match data
let currentMatchData = [];
let timeRange = { min: 0, max: 0 };
let currentSimTime = 0;

// Elements
const loadingEl = document.getElementById('loading');
const mapSelect = document.getElementById('map-select');
const matchSelect = document.getElementById('match-select');
const btnLoadMatch = document.getElementById('btn-load-match');
const timelineContainer = document.getElementById('timeline-container');
const timeSlider = document.getElementById('time-slider');
const timeDisplay = document.getElementById('time-display');
const btnPlay = document.getElementById('btn-play');
const playbackSpeed = document.getElementById('playback-speed');

const chkPaths = document.getElementById('filter-paths');
const chkBots = document.getElementById('filter-bots');
const chkKills = document.getElementById('filter-kills');
const chkLoot = document.getElementById('filter-loot');

// Animation state
let isPlaying = false;
let animationFrameId = null;
let lastUptime = 0;

function showLoading(show) {
    loadingEl.style.display = show ? 'flex' : 'none';
}

function initMap() {
    // Standard unprojected CRS for flat maps
    map = L.map('map', {
        crs: L.CRS.Simple,
        minZoom: -1,
        maxZoom: 3,
        zoomControl: true,
        attributionControl: false
    });

    pathLayerGroup = L.layerGroup().addTo(map);
    eventLayerGroup = L.layerGroup().addTo(map);

    loadMapList();
}

async function loadMapList() {
    try {
        const res = await fetch('/api/maps');
        const data = await res.json();

        mapSelect.innerHTML = '<option value="" disabled selected>Select a Map...</option>';
        data.maps.forEach(m => {
            if (MAP_CONFIGS[m]) {
                const opt = document.createElement('option');
                opt.value = m;
                opt.textContent = m;
                mapSelect.appendChild(opt);
            }
        });
    } catch (e) {
        console.error("Failed to load maps:", e);
        matchSelect.innerHTML = '<option value="" disabled selected>Backend offline</option>';
    }
}

async function loadMatchesForMap(mapId) {
    showLoading(true);
    matchSelect.disabled = true;
    btnLoadMatch.disabled = true;

    try {
        const res = await fetch(`/api/matches?map_id=${mapId}`);
        const data = await res.json();

        matchSelect.innerHTML = '<option value="" disabled selected>Select Match...</option>';
        data.matches.forEach(m => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m.split('.')[0]; // strip .nakama-0 visually
            matchSelect.appendChild(opt);
        });

        matchSelect.disabled = false;
    } catch (e) {
        console.error("Failed to load matches:", e);
    } finally {
        showLoading(false);
    }
}

function setMapImage(mapId) {
    const config = MAP_CONFIGS[mapId];
    if (!config) return;
    currentMapConfig = config;

    if (imageOverlay) {
        map.removeLayer(imageOverlay);
    }

    // Bottom-Left (0, 1024) to Top-Right (1024, 0)
    // In Leaflet CRS.Simple, y grows downward if we don't invert, but mathematically:
    // [y, x] is the bound array.
    const bounds = [[0, 0], [1024, 1024]];

    imageOverlay = L.imageOverlay(config.image, bounds).addTo(map);
    map.fitBounds(bounds);
}

// Convert Game World (X, Z) to Leaflet (Y, X) on a 1024x1024 image
function worldToLatLng(x, z) {
    const config = currentMapConfig;
    // Step 1: UV (0 to 1)
    const u = (x - config.originX) / config.scale;
    const v = (z - config.originZ) / config.scale;

    // Step 2: Pixel Coords onto 1024x1024
    const pixel_x = u * 1024;
    const pixel_y = (1 - v) * 1024; // Y is inverted on images

    // Leaflet LatLng takes [y, x] which maps to [pixel_y, pixel_x] in simple CRS
    return [pixel_y, pixel_x];
}

async function loadMatch(matchId) {
    showLoading(true);
    timelineContainer.style.display = 'none';
    pathLayerGroup.clearLayers();
    eventLayerGroup.clearLayers();
    pausePlayback();

    try {
        const res = await fetch(`/api/match/${matchId}`);
        const result = await res.json();
        currentMatchData = result.data.filter(row => row.x !== "" && row.z !== "" && row.ts !== "");

        if (currentMatchData.length === 0) {
            alert("No valid coordinate data for this match.");
            return;
        }

        // Parse timestamps
        currentMatchData.forEach(r => {
            r.parsedDate = new Date(r.ts);
            r.ms = r.parsedDate.getTime();
        });

        // Initialize timeline
        timeRange.min = currentMatchData[0].ms;
        timeRange.max = currentMatchData[currentMatchData.length - 1].ms;
        currentSimTime = timeRange.min;

        timeSlider.min = timeRange.min;
        timeSlider.max = timeRange.max;
        timeSlider.value = currentSimTime;

        timelineContainer.style.display = 'flex';
        renderFrame();

    } catch (e) {
        console.error("Error loading match:", e);
        alert("Error loading match data.");
    } finally {
        showLoading(false);
    }
}

function renderFrame() {
    updateTimeDisplay();

    pathLayerGroup.clearLayers();
    eventLayerGroup.clearLayers();

    const showBots = chkBots.checked;
    const showPaths = chkPaths.checked;
    const showKills = chkKills.checked;
    const showLoot = chkLoot.checked;

    // Filter events up to 'currentSimTime'
    const visibleData = currentMatchData.filter(d => d.ms <= currentSimTime);

    // Group by user to draw paths
    const userPaths = {};

    visibleData.forEach(row => {
        const isBot = !isNaN(row.user_id) && !row.user_id.includes("-");

        if (isBot && !showBots) return;

        // Path tracking
        if (showPaths && (row.event_type === 'Position' || row.event_type === 'BotPosition')) {
            if (!userPaths[row.user_id]) {
                userPaths[row.user_id] = { isBot, pts: [] };
            }
            userPaths[row.user_id].pts.push(worldToLatLng(row.x, row.z));
        }

        // Event Pins
        if (showKills && (row.event_type.includes('Kill') || row.event_type === 'KilledByStorm')) {
            const ll = worldToLatLng(row.x, row.z);
            let color = 'red';
            if (row.event_type === 'KilledByStorm') color = 'purple';

            L.circleMarker(ll, {
                radius: 5, fillColor: color, color: '#fff', weight: 1, fillOpacity: 1
            }).bindPopup(`<b>${row.event_type}</b><br/>${row.parsedDate.toISOString()}`).addTo(eventLayerGroup);
        }

        if (showLoot && row.event_type === 'Loot') {
            const ll = worldToLatLng(row.x, row.z);
            L.circleMarker(ll, {
                radius: 4, fillColor: 'yellow', color: '#000', weight: 1, fillOpacity: 0.8
            }).bindPopup(`<b>Looted</b><br/>${row.parsedDate.toISOString()}`).addTo(eventLayerGroup);
        }
    });

    // Draw paths and current heads
    Object.keys(userPaths).forEach(uid => {
        const pathData = userPaths[uid];
        const color = pathData.isBot ? '#64748b' : '#3b82f6';

        // Draw tail
        if (pathData.pts.length > 1) {
            L.polyline(pathData.pts, { color, weight: 2, opacity: 0.5 }).addTo(pathLayerGroup);
        }

        // Draw head
        if (pathData.pts.length > 0) {
            const lastPt = pathData.pts[pathData.pts.length - 1];
            L.circleMarker(lastPt, {
                radius: 6,
                fillColor: color,
                color: '#fff',
                weight: 2,
                fillOpacity: 1
            }).bindPopup(`Player UI: ${uid}<br/>Status: Active`).addTo(pathLayerGroup);
        }
    });
}

function updateTimeDisplay() {
    const d = new Date(currentSimTime);
    timeDisplay.textContent = d.toISOString().substr(11, 12); // HH:MM:SS.mmm
}

// Playback Logic
function togglePlayback() {
    if (isPlaying) {
        pausePlayback();
    } else {
        startPlayback();
    }
}

function startPlayback() {
    if (currentSimTime >= timeRange.max) {
        currentSimTime = timeRange.min;
    }
    isPlaying = true;
    lastUptime = performance.now();
    btnPlay.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>`;
    animationFrameId = requestAnimationFrame(animationLoop);
}

function pausePlayback() {
    isPlaying = false;
    btnPlay.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
    cancelAnimationFrame(animationFrameId);
}

function animationLoop(uptime) {
    if (!isPlaying) return;

    const deltaMs = uptime - lastUptime;
    lastUptime = uptime;

    const speedMultiplier = parseFloat(playbackSpeed.value);
    currentSimTime += (deltaMs * speedMultiplier);

    if (currentSimTime >= timeRange.max) {
        currentSimTime = timeRange.max;
        pausePlayback();
    }

    timeSlider.value = currentSimTime;
    renderFrame();

    if (isPlaying) {
        animationFrameId = requestAnimationFrame(animationLoop);
    }
}

// Event Listeners
mapSelect.addEventListener('change', (e) => {
    const mapId = e.target.value;
    setMapImage(mapId);
    loadMatchesForMap(mapId);
});

matchSelect.addEventListener('change', () => {
    btnLoadMatch.disabled = false;
});

btnLoadMatch.addEventListener('click', () => {
    loadMatch(matchSelect.value);
});

timeSlider.addEventListener('input', (e) => {
    currentSimTime = parseFloat(e.target.value);
    renderFrame();
});

btnPlay.addEventListener('click', togglePlayback);

[chkPaths, chkBots, chkKills, chkLoot].forEach(el => {
    el.addEventListener('change', () => {
        if (currentMatchData.length > 0) renderFrame();
    });
});

// Boot
window.onload = initMap;
