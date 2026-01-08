// ============================================
// CONFIGURATION
// ============================================
const SUPABASE_URL = 'https://hkvyshzgjlxzzuipaoyi.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhrdnlzaHpnamx4enp1aXBhb3lpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc3ODU1OTAsImV4cCI6MjA4MzM2MTU5MH0.ZMFVjKHdSfZTYcYZJXmQjtGteAx1hcu7w-TgAOOQNEU';

// ============================================
// Initialize Supabase
// ============================================
// We use 'db' instead of 'supabase' to avoid conflict with the global window.supabase library
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ============================================
// State
// ============================================
let pairingId = null;
let files = [];
let subscription = null;

// ============================================
// DOM Elements
// ============================================
const screens = {
    loading: document.getElementById('loading-screen'),
    pairing: document.getElementById('pairing-screen'),
    main: document.getElementById('main-screen'),
    error: document.getElementById('error-screen')
};

const elements = {
    fileInput: document.getElementById('file-input'),
    uploadZone: document.getElementById('upload-zone'),
    filesList: document.getElementById('files-list'),
    filesCount: document.getElementById('files-count'),
    uploadProgress: document.getElementById('upload-progress'),
    progressText: document.getElementById('progress-text'),
    progressFill: document.getElementById('progress-fill'),
    continueBtn: document.getElementById('continue-btn'),
    retryBtn: document.getElementById('retry-btn')
};

// ============================================
// Initialize App
// ============================================
async function init() {
    // Check URL for pairing ID
    const urlParams = new URLSearchParams(window.location.search);
    const pairParam = urlParams.get('pair');

    // Check localStorage for existing pairing
    const storedPairing = localStorage.getItem('pairingId');

    if (pairParam) {
        // New pairing from QR code
        pairingId = pairParam;
        localStorage.setItem('pairingId', pairingId);
        // Clean URL
        window.history.replaceState({}, '', window.location.pathname);

        // Update last_active_at to signal connection to the plugin
        await db
            .from('pairings')
            .update({ last_active_at: new Date().toISOString() })
            .eq('id', pairingId);

        showScreen('pairing');
    } else if (storedPairing) {
        // Existing pairing
        pairingId = storedPairing;
        await verifyPairing();
    } else {
        // No pairing
        showScreen('error');
    }

    // Check for shared files (PWA Share Target)
    await handleSharedFiles();
}

// ============================================
// Verify Pairing Exists
// ============================================
async function verifyPairing() {
    const { data, error } = await db
        .from('pairings')
        .select('id')
        .eq('id', pairingId)
        .single();

    if (error || !data) {
        handleDisconnect('Session expired or was ended');
        return false;
    }

    // Update last active
    await db
        .from('pairings')
        .update({ last_active_at: new Date().toISOString() })
        .eq('id', pairingId);

    showScreen('main');
    await fetchFiles();
    subscribeToFiles();
    startHeartbeat();
    return true;
}

// ============================================
// Heartbeat - Check if pairing still exists
// ============================================
let heartbeatInterval = null;

function startHeartbeat() {
    if (heartbeatInterval) clearInterval(heartbeatInterval);

    heartbeatInterval = setInterval(async () => {
        if (!pairingId) {
            clearInterval(heartbeatInterval);
            return;
        }

        const { data, error } = await db
            .from('pairings')
            .select('id')
            .eq('id', pairingId)
            .single();

        if (error || !data) {
            clearInterval(heartbeatInterval);
            handleDisconnect('Device was unpaired from Figma');
        }
    }, 3000); // Check every 3 seconds for faster disconnect detection
}

function stopHeartbeat() {
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }
}

// ============================================
// Handle PWA Share Target
// ============================================
async function handleSharedFiles() {
    if ('launchQueue' in window) {
        window.launchQueue.setConsumer(async (launchParams) => {
            if (launchParams.files && launchParams.files.length > 0) {
                const fileHandles = launchParams.files;
                const filesToUpload = [];

                for (const handle of fileHandles) {
                    const file = await handle.getFile();
                    filesToUpload.push(file);
                }

                if (filesToUpload.length > 0 && pairingId) {
                    await uploadFiles(filesToUpload);
                }
            }
        });
    }
}

// ============================================
// Screen Management
// ============================================
function showScreen(name) {
    Object.values(screens).forEach(s => s.classList.add('hidden'));
    screens[name].classList.remove('hidden');
}

// ============================================
// File Upload
// ============================================
async function uploadFiles(fileList) {
    if (!pairingId || fileList.length === 0) return;

    // Show upload status bar
    const uploadStatus = document.getElementById('upload-status');
    const uploadStatusFilename = document.getElementById('upload-status-filename');
    const uploadStatusProgress = document.getElementById('upload-status-progress');
    const uploadProgressFill = document.getElementById('upload-progress-fill');

    uploadStatus.classList.add('visible');
    uploadProgressFill.style.width = '0%';
    uploadStatusProgress.textContent = '0%';

    let uploaded = 0;
    const total = fileList.length;

    for (const file of fileList) {
        // Validate file
        if (file.size > 20 * 1024 * 1024) {
            showToast(`${file.name} is too large (max 20MB)`);
            continue;
        }

        const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
        if (!allowedTypes.includes(file.type)) {
            showToast(`${file.name} is not a supported format`);
            continue;
        }

        // Update status
        uploadStatusFilename.textContent = `Uploading ${file.name}... (${uploaded + 1}/${total})`;

        try {
            const fileName = `${Date.now()}_${file.name}`;
            const storagePath = `${pairingId}/${fileName}`;

            // Upload to Supabase Storage
            const { error: uploadError } = await db.storage
                .from('files')
                .upload(storagePath, file, { contentType: file.type });

            if (uploadError) throw uploadError;

            // Get public URL
            const { data: urlData } = db.storage
                .from('files')
                .getPublicUrl(storagePath);

            // Insert file record
            await db.from('files').insert({
                pairing_id: pairingId,
                name: file.name,
                type: file.type,
                size: file.size,
                storage_path: storagePath,
                public_url: urlData.publicUrl,
                source: 'phone'
            });

            uploaded++;

            // Update progress
            const progress = Math.round((uploaded / total) * 100);
            uploadProgressFill.style.width = `${progress}%`;
            uploadStatusProgress.textContent = `${progress}%`;

        } catch (err) {
            showToast(`Failed to upload ${file.name}`);
        }
    }

    // Hide upload status bar after completion
    if (uploaded > 0) {
        uploadStatusFilename.textContent = `Uploaded ${uploaded} file${uploaded > 1 ? 's' : ''}`;
        setTimeout(() => {
            uploadStatus.classList.remove('visible');
        }, 2000);
        showToast(`✅ Uploaded ${uploaded} file${uploaded > 1 ? 's' : ''}`);
        await fetchFiles();
    } else {
        uploadStatus.classList.remove('visible');
    }
}

// ============================================
// Fetch Files
// ============================================
async function fetchFiles() {
    const { data, error } = await db
        .from('files')
        .select('*')
        .eq('pairing_id', pairingId)
        .order('created_at', { ascending: false })
        .limit(20);

    if (!error) {
        files = data || [];
        renderFiles();
    }
}

// ============================================
// Subscribe to Realtime Updates
// ============================================
let pairingSubscription = null;

function subscribeToFiles() {
    if (subscription) subscription.unsubscribe();
    if (pairingSubscription) pairingSubscription.unsubscribe();

    // Subscribe to file changes
    subscription = db
        .channel(`files:${pairingId}`)
        .on('postgres_changes',
            { event: '*', schema: 'public', table: 'files', filter: `pairing_id=eq.${pairingId}` },
            (payload) => {
                if (payload.eventType === 'INSERT') {
                    files.unshift(payload.new);
                    renderFiles();
                    if (payload.new.source === 'figma') {
                        showToast('New file from Figma');
                    }
                } else if (payload.eventType === 'DELETE') {
                    files = files.filter(f => f.id !== payload.old.id);
                    renderFiles();
                }
            }
        )
        .subscribe();

    // Subscribe to pairing deletion (detect unpair from Figma)
    pairingSubscription = db
        .channel(`pairing:${pairingId}`)
        .on('postgres_changes',
            { event: 'DELETE', schema: 'public', table: 'pairings', filter: `id=eq.${pairingId}` },
            () => {
                handleDisconnect('Device was unpaired from Figma');
            }
        )
        .subscribe();
}

// ============================================
// Handle Disconnect
// ============================================
function handleDisconnect(reason) {
    // Cleanup subscriptions
    if (subscription) subscription.unsubscribe();
    if (pairingSubscription) pairingSubscription.unsubscribe();
    subscription = null;
    pairingSubscription = null;

    // Stop heartbeat polling
    stopHeartbeat();

    // Clear local state
    localStorage.removeItem('pairingId');
    pairingId = null;
    files = [];

    // Update UI
    updateConnectionStatus(false, reason);
    showScreen('error');
    showToast(reason || 'Disconnected');
}

// ============================================
// Update Connection Status
// ============================================
function updateConnectionStatus(connected, message) {
    const statusEl = document.getElementById('connection-status');
    if (statusEl) {
        if (connected) {
            statusEl.className = 'status-pill visible';
            statusEl.innerHTML = '<span class="status-dot"></span> Connected';
        } else {
            statusEl.className = 'status-pill visible';
            statusEl.style.background = 'rgba(255, 69, 58, 0.15)';
            statusEl.style.color = '#FF453A';
            statusEl.innerHTML = '<span class="status-dot"></span> Disconnected';
        }
    }
}

// ============================================
// Render Files List
// ============================================
function renderFiles() {
    elements.filesCount.textContent = files.length;

    if (files.length === 0) {
        elements.filesList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📁</div>
        <p>No files yet</p>
        <p class="empty-hint">Upload files to send them to Figma</p>
      </div>
    `;
        return;
    }

    elements.filesList.innerHTML = files.map(file => `
    <div class="file-item" data-id="${file.id}">
      <img class="file-thumb" src="${file.public_url}" alt="" loading="lazy" onerror="this.src='data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 40 40%22><rect fill=%22%23252525%22 width=%2240%22 height=%2240%22/><text x=%2220%22 y=%2225%22 text-anchor=%22middle%22 fill=%22%23666%22 font-size=%2214%22>📄</text></svg>'">
      <div class="file-info">
        <div class="file-name">${file.name}</div>
        <div class="file-meta">
          <span>${file.source === 'phone' ? 'Phone' : 'Figma'}</span>
          <span>•</span>
          <span>${formatSize(file.size)}</span>
        </div>
      </div>
      <div class="file-actions" style="display: flex; gap: 8px;">
        <button class="file-action" onclick="downloadFile('${file.public_url}', '${file.name}')" aria-label="Download">
          <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
        </button>
        <button class="file-action" onclick="shareFile('${file.public_url}', '${file.name}')" aria-label="Share">
          <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
          </svg>
        </button>
      </div>
    </div>
  `).join('');
}

// ============================================
// File Actions
// ============================================
async function downloadFile(url, name) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
}

async function shareFile(url, name) {
    if (navigator.share) {
        try {
            const response = await fetch(url);
            const blob = await response.blob();
            const file = new File([blob], name, { type: blob.type });
            await navigator.share({ files: [file], title: name });
        } catch (err) {
            if (err.name !== 'AbortError') {
                showToast('Share failed');
            }
        }
    } else {
        await navigator.clipboard.writeText(url);
        showToast('Link copied!');
    }
}

// ============================================
// Helpers
// ============================================
function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function showToast(message) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    // Trigger animation
    requestAnimationFrame(() => {
        toast.classList.add('visible');
    });

    setTimeout(() => {
        toast.classList.remove('visible');
        setTimeout(() => toast.remove(), 400);
    }, 2500);
}

// ============================================
// Event Listeners
// ============================================
elements.uploadZone.addEventListener('click', () => elements.fileInput.click());

elements.fileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
        uploadFiles(Array.from(e.target.files));
        e.target.value = '';
    }
});

elements.uploadZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    elements.uploadZone.classList.add('dragover');
});

elements.uploadZone.addEventListener('dragleave', () => {
    elements.uploadZone.classList.remove('dragover');
});

elements.uploadZone.addEventListener('drop', (e) => {
    e.preventDefault();
    elements.uploadZone.classList.remove('dragover');
    if (e.dataTransfer.files.length > 0) {
        uploadFiles(Array.from(e.dataTransfer.files));
    }
});

elements.continueBtn.addEventListener('click', async () => {
    showScreen('main');
    await fetchFiles();
    subscribeToFiles();
});

elements.retryBtn.addEventListener('click', () => {
    window.location.reload();
});

// Download all files
document.getElementById('download-all-btn').addEventListener('click', async () => {
    if (files.length === 0) {
        showToast('No files to download');
        return;
    }

    showToast(`Downloading ${files.length} file${files.length > 1 ? 's' : ''}...`);

    for (const file of files) {
        try {
            const response = await fetch(file.public_url);
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);

            // Small delay between downloads to avoid browser blocking
            await new Promise(resolve => setTimeout(resolve, 100));
        } catch (err) {
            showToast(`Failed to download ${file.name}`);
        }
    }

    showToast('✅ Download complete');
});

// ============================================
// QR Code Scanner
// ============================================
let scannerStream = null;
let scannerAnimationFrame = null;

const scanQrBtn = document.getElementById('scan-qr-btn');
const closeScannerBtn = document.getElementById('close-scanner-btn');
const scannerView = document.getElementById('scanner-view');
const errorView = document.getElementById('error-view');
const scannerVideo = document.getElementById('scanner-video');

scanQrBtn.addEventListener('click', startScanner);
closeScannerBtn.addEventListener('click', stopScanner);

async function startScanner() {
    try {
        // Request camera access
        scannerStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' } // Use back camera on mobile
        });

        scannerVideo.srcObject = scannerStream;

        // Show scanner view
        errorView.classList.add('hidden');
        scannerView.classList.remove('hidden');

        // Start scanning
        scannerVideo.addEventListener('loadedmetadata', () => {
            scanQRCode();
        });
    } catch (err) {
        showToast('Camera access denied');
        console.error('Camera error:', err);
    }
}

function stopScanner() {
    // Stop camera stream
    if (scannerStream) {
        scannerStream.getTracks().forEach(track => track.stop());
        scannerStream = null;
    }

    // Stop animation frame
    if (scannerAnimationFrame) {
        cancelAnimationFrame(scannerAnimationFrame);
        scannerAnimationFrame = null;
    }

    // Hide scanner view
    scannerView.classList.add('hidden');
    errorView.classList.remove('hidden');
}

function scanQRCode() {
    if (!scannerStream) return;

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');

    canvas.width = scannerVideo.videoWidth;
    canvas.height = scannerVideo.videoHeight;

    context.drawImage(scannerVideo, 0, 0, canvas.width, canvas.height);
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);

    // Scan for QR code
    const code = jsQR(imageData.data, imageData.width, imageData.height);

    if (code) {
        // QR code found!
        handleQRCode(code.data);
    } else {
        // Keep scanning
        scannerAnimationFrame = requestAnimationFrame(scanQRCode);
    }
}

function handleQRCode(data) {
    stopScanner();

    // Extract pairing ID from URL
    try {
        const url = new URL(data);
        const pairParam = url.searchParams.get('pair');

        if (pairParam) {
            showToast('QR code scanned! Connecting...');

            // Store pairing ID and reload
            localStorage.setItem('pairingId', pairParam);

            // Update URL and reinitialize
            window.history.replaceState({}, '', `${window.location.pathname}?pair=${pairParam}`);
            window.location.reload();
        } else {
            showToast('Invalid QR code');
        }
    } catch (err) {
        showToast('Invalid QR code format');
        console.error('QR parse error:', err);
    }
}

// ============================================
// Start App
// ============================================
init();
