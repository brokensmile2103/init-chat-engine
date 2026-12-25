document.addEventListener('DOMContentLoaded', function () {
    if (typeof InitChatEngineData === 'undefined') return;

    // Container mặc định có id "init-chatbox-root", nhưng shortcode cho phép đổi id
    // (vd: [init_chatbox id="my-chat"]). Trước 1.3.8 JS chỉ tìm đúng id mặc định nên
    // chat không khởi động khi dùng id tùy chỉnh.
    const customRootId = InitChatEngineData.shortcode_atts && InitChatEngineData.shortcode_atts.id;
    const root = document.getElementById('init-chatbox-root') ||
        (customRootId ? document.getElementById(customRootId) : null);
    if (!root) return;

    // DOM elements
    const messagesEl = document.getElementById('init-chatbox-messages');
    const messagesListEl = document.getElementById('init-chatbox-messages-list');
    const loadingEl = document.getElementById('init-chatbox-loading');
    const formEl = document.getElementById('init-chatbox-form');
    const inputMsg = document.getElementById('init-chatbox-message');
    const inputName = document.getElementById('init-chatbox-guest-name');
    const btnSetName = document.getElementById('init-chatbox-set-name');
    const currentNameBox = document.getElementById('init-chatbox-current-display');
    const btnChangeName = document.getElementById('init-chatbox-change-name');
    const formNameBlock = document.getElementById('init-chatbox-name-form');
    const activeBlock = document.getElementById('init-chatbox-active');
    const loadMoreBtn = document.getElementById('init-chatbox-load-more-btn');
    const loadMoreEl = document.getElementById('init-chatbox-load-more');
    const errorEl = document.getElementById('init-chatbox-error');
    const errorTextEl = document.getElementById('init-chatbox-error-text');
    const errorCloseEl = document.getElementById('init-chatbox-error-close');
    const connectionStatusEl = document.getElementById('init-chatbox-connection-status');
    const charCountEl = document.getElementById('init-chatbox-char-count');
    const charCountGuestEl = document.getElementById('init-chatbox-char-count-guest');
    const rateLimitEl = document.getElementById('init-chatbox-rate-limit');
    const rateLimitGuestEl = document.getElementById('init-chatbox-rate-limit-guest');

    // Configuration from localized data
    const config = {
        sendUrl: InitChatEngineData.send_url,
        fetchUrl: InitChatEngineData.rest_url,
        allowGuests: InitChatEngineData.allow_guests,
        currentUser: InitChatEngineData.current_user,
        showAvatars: InitChatEngineData.show_avatars,
        showTimestamps: InitChatEngineData.show_timestamps,
        enableNotifications: InitChatEngineData.enable_notifications,
        enableSounds: InitChatEngineData.enable_sounds,
        maxMessageLength: InitChatEngineData.max_message_length || 500,
        rateLimit: InitChatEngineData.rate_limit || 10,
        // Phòng chat (1.3.9): '' = phòng mặc định. room_token là chữ ký do server
        // in sẵn vào trang, bắt buộc phải gửi kèm khi dùng phòng riêng.
        room: InitChatEngineData.room || '',
        roomToken: InitChatEngineData.room_token || '',
        // Request treo quá lâu (máy sleep, đổi mạng...) sẽ bị hủy để không chặn
        // các lần poll sau (fetchNewMessages bỏ qua khi còn request đang chạy).
        requestTimeout: 20000,
        i18n: InitChatEngineData.i18n || {},
        // 1.4.1 "Người đã xem" (chỉ thành viên đã đăng nhập)
        seen: InitChatEngineData.seen || { enabled: false, max_avatars: 5 }
    };

    // ===== SEEN RECEIPTS STATE (1.4.1) =====
    // authPoll: gửi nonce khi poll để server biết ai đang xem. Nonce hết hạn (thường do
    // page cache) -> tắt authPoll, chat vẫn chạy bình thường như khách.
    const seenState = {
        enabled: !!(config.seen && config.seen.enabled),
        authPoll: !!(config.seen && config.seen.enabled && InitChatEngineData.nonce),
        seenId: 0,
        sentId: 0,               // vị trí đã gửi lên server (1.4.4)
        v: '',
        t: 0,
        readers: [],             // [[user_id, message_id], ...] người đọc mới nhất trước
        profiles: new Map(),     // user_id -> [name, avatar]
        signature: '',
        renderQueued: false
    };

    // State management
    let state = {
        guestName: localStorage.getItem('init_chatbox_guest_name') || '',
        lastMessageId: 0,
        firstMessageId: null,
        isLoadingHistory: false,
        hasMoreHistory: true,
        isInitialLoading: true,
        userScrolledUp: false,
        lastScrollTop: 0,
        scrollThreshold: 50,
        loadHistoryDelay: 200,
        isSending: false,
        lastSendTime: 0,
        sendCooldown: 500,
        connectionLost: false,
        loadMoreButtonVisible: false,
        lastScrollDirection: 'down',
        scrollStabilityTimer: null,
        // NEW: Request management
        pendingRequests: new Map(), // Track ongoing requests
        requestQueue: [], // Queue for requests when network is slow
        isProcessingQueue: false,
        retryCount: 0,
        maxRetries: 3,
        retryDelay: 1000,
        // NEW: Message cache for timestamp updates
        messageCache: new Map(), // messageId -> message data
        // 1.4.4
        refetchQueued: false, // có người xin lấy tin trong lúc request khác đang chạy
        catchingUp: false     // còn tin chưa lấy hết sau 1 lượt
    };

    // Enhanced polling system with better error handling
    let polling = {
        interval: 3500,
        minInterval: 3500, // 3.5s - đủ nhanh cho cảm giác realtime, giảm ~40% request so với 2s
        maxInterval: 10000, // 10s khi tab background / không hoạt động
        // NEW: Chatbox không nằm trong viewport (tab vẫn active, nhưng user cuộn qua
        // chỗ khác của trang) => giãn polling xa hơn nữa so với maxInterval thông thường
        viewportMaxInterval: 20000, // 20s khi chatbox ngoài viewport
        timer: null,
        isWindowFocused: true,
        isInputFocused: false,
        isInViewport: true, // NEW: cập nhật bởi IntersectionObserver bên dưới
        consecutiveEmptyFetches: 0,
        consecutiveErrors: 0, // NEW: Track consecutive errors
        lastActivity: Date.now(),
        lastMessageTime: Date.now(),
        backoffMultiplier: 1.5, // NEW: Exponential backoff
        isOnline: navigator.onLine, // NEW: Online status
        // NEW: Tạm dừng hẳn polling (không chỉ giãn interval) khi tab ẩn quá lâu
        isPaused: false,
        pauseAfter: 10 * 60 * 1000 // 10 phút không hoạt động + tab ẩn => dừng poll
    };

    // ===== FILE BÁO HIỆU (1.4.4) =====
    // Hỏi 1 file JSON tĩnh nhỏ trước (không chạy PHP, không chạm DB), token trong file đổi mới
    // gọi REST. File chỉ là GỢI Ý, không bao giờ được tin tuyệt đối:
    // - Vẫn hỏi REST định kỳ (safetyInterval) dù file nói không có gì mới.
    // - File cũ hơn điều server đã nói, hoặc REST có tin mới mà file không đổi (CDN giữ bản cũ,
    //   nhiều máy chủ không dùng chung ổ đĩa...) -> bỏ file, quay về hỏi REST như trước.
    // - File lỗi / 404 -> hỏi REST ngay trong lượt đó.
    // - ack chỉ đổi SAU KHI REST trả lời thành công, nên lỗi mạng giữa chừng không làm mất tin.
    const signal = {
        url: '',          // URL file (server gửi trong GET /messages), '' = không dùng
        ack: '',          // token ứng với dữ liệu đang hiện
        time: 0,          // thời điểm (ms, giờ server) mới nhất server từng báo
        busy: false,
        fails: 0,
        offUntil: 0,      // tạm nghỉ tới thời điểm này
        suspect: '',      // token "không đổi" trong khi REST lại có tin mới
        idRetries: 0,
        proven: false,    // file đã từng báo đúng 1 tin mới
        lastRest: 0,
        minInterval: 2500,
        maxVisibleInterval: 5000,
        timeout: 8000,
        storageKey: 'init_chatbox_signal_off'
    };

    // Title notification system
    let titleNotification = {
        originalTitle: document.title,
        blinkTimer: null,
        blinkState: false
    };

    // ===== REQUEST MANAGEMENT =====

    function generateRequestId() {
        return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    function abortPendingRequests(type = 'fetch') {
        for (const [id, request] of state.pendingRequests) {
            if (request.type === type) {
                if (request.controller) {
                    request.controller.abort();
                }
                state.pendingRequests.delete(id);
            }
        }
    }

    function createManagedRequest(url, options = {}, type = 'fetch') {
        const requestId = generateRequestId();
        const controller = new AbortController();
        let timedOut = false;
        
        const requestData = {
            id: requestId,
            type: type,
            controller: controller,
            timestamp: Date.now(),
            url: url
        };
        
        state.pendingRequests.set(requestId, requestData);
        
        // Add abort signal to options
        options.signal = controller.signal;

        // Luôn lấy dữ liệu mới từ server, không dùng HTTP cache của trình duyệt
        // (tránh kẹt ở 1 response rỗng cũ của cùng URL ?after_id=X).
        if (!options.cache) {
            options.cache = 'no-store';
        }

        // Timeout: request treo (vd: sau khi máy sleep / đổi wifi) sẽ bị hủy và
        // được tính là lỗi mạng -> cơ chế retry / backoff xử lý tiếp như bình thường.
        const timeoutId = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, config.requestTimeout);
        
        const requestPromise = fetch(url, options)
            .then(response => {
                clearTimeout(timeoutId);
                state.pendingRequests.delete(requestId);
                return response;
            })
            .catch(error => {
                clearTimeout(timeoutId);
                state.pendingRequests.delete(requestId);
                if (error.name === 'AbortError') {
                    if (timedOut) {
                        return Promise.reject(new Error('Request timeout'));
                    }
                    console.debug('Request aborted:', requestId);
                    return Promise.reject(new Error('Request aborted'));
                }
                throw error;
            });
            
        return { requestId, promise: requestPromise, controller };
    }

    // ===== UTILITY FUNCTIONS =====

    // Ghép query string an toàn cho cả 2 dạng REST URL: /wp-json/... (pretty
    // permalink) và index.php?rest_route=... (permalink "Plain"). Trước 1.3.8 luôn
    // nối bằng "?" nên ở dạng Plain URL bị hỏng (2 dấu "?") -> REST trả 404 và chat
    // không tải được tin nhắn.
    function withQuery(baseUrl, query) {
        return baseUrl + (baseUrl.indexOf('?') === -1 ? '?' : '&') + query;
    }

    // Thêm tham số phòng (room + room_token) vào URL REST - phòng mặc định thì bỏ qua
    // để URL giữ nguyên như các bản trước.
    function withRoom(url) {
        if (!config.room) return url;
        return withQuery(url, `room=${encodeURIComponent(config.room)}&room_token=${encodeURIComponent(config.roomToken)}`);
    }

    // ===== FX KEYWORD (PER-MESSAGE) =====
    function escapeRegExp(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    let FX_RULES_COMPILED = null;
    function getCompiledFXRules() {
        if (FX_RULES_COMPILED) return FX_RULES_COMPILED;
        if (typeof FX_KEYWORDS !== 'object') return (FX_RULES_COMPILED = { list: [], re: null });
        
        const list = [];
        Object.entries(FX_KEYWORDS).forEach(([effect, entries]) => {
            entries.forEach(({ keyword, emoji }) => {
                if (!keyword) return;
                list.push({
                    effect,
                    emoji: emoji || null,
                    keyword,
                    pattern: `\\b${escapeRegExp(keyword)}\\b`
                });
            });
        });
        if (!list.length) return (FX_RULES_COMPILED = { list: [], re: null });
        
        const parts = list.map((r, i) => `(?<K${i}>${r.pattern})`);
        const re = new RegExp(parts.join('|'), 'gi');
        return (FX_RULES_COMPILED = { list, re });
    }

    function applyFXInMessageContainer(container) {
        const { list, re } = getCompiledFXRules();
        if (!re || !container) return;
        
        const walker = document.createTreeWalker(
            container,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    const p = node.parentElement;
                    if (!p) return NodeFilter.FILTER_REJECT;
                    if (p.closest('script,style,a.fx-keyword')) return NodeFilter.FILTER_REJECT;
                    if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                }
            }
        );
        
        const textNodes = [];
        while (walker.nextNode()) textNodes.push(walker.currentNode);
        
        textNodes.forEach((textNode) => {
            const text = textNode.nodeValue;
            re.lastIndex = 0;
            if (!re.test(text)) return;
            re.lastIndex = 0;
            
            const frag = document.createDocumentFragment();
            let lastIndex = 0;
            let m;
            while ((m = re.exec(text)) !== null) {
                const start = m.index;
                const end = re.lastIndex;
                if (start > lastIndex) {
                    frag.appendChild(document.createTextNode(text.slice(lastIndex, start)));
                }
                let ruleIndex = -1;
                for (let i = 0; i < list.length; i++) {
                    if (m.groups && m.groups[`K${i}`]) { ruleIndex = i; break; }
                }
                const rule = list[ruleIndex];
                const a = document.createElement('a');
                a.href = '#';
                a.className = 'fx-keyword';
                a.dataset.effect = rule.effect;
                if (rule.emoji) a.dataset.emoji = rule.emoji;
                a.textContent = text.slice(start, end);
                a.addEventListener('click', (e) => {
                    e.preventDefault();
                    try { runEffect(rule.effect, rule.emoji); } catch {}
                });
                frag.appendChild(a);
                lastIndex = end;
            }
            if (lastIndex < text.length) {
                frag.appendChild(document.createTextNode(text.slice(lastIndex)));
            }
            textNode.parentNode.replaceChild(frag, textNode);
        });
    }

    // Escape cho cả nội dung text LẪN giá trị thuộc tính HTML. Bản cũ dùng
    // textContent -> innerHTML, cách này KHÔNG escape dấu nháy (" và '), nên chuỗi
    // do người dùng nhập (tên hiển thị, URL trong tin nhắn) có thể thoát khỏi
    // thuộc tính src/alt/href/data-* khi ghép vào template HTML.
    const HTML_ESCAPE_MAP = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    };

    function escapeHTML(str) {
        if (str === null || str === undefined || str === '') return '';
        return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
    }

    // Class dùng để ẩn phần tử: chỉ cần dò 1 lần cho cả trang. Bản cũ tạo div test
    // + getComputedStyle() 3 lần (ép trình duyệt tính lại layout) MỖI lần gọi
    // hideElement().
    let detectedHideClass;

    function getHideClass() {
        if (detectedHideClass !== undefined) return detectedHideClass;

        const testDiv = document.createElement('div');
        document.body.appendChild(testDiv);

        detectedHideClass = null;
        for (const cls of ['uk-hidden', 'hidden', 'ice-hidden']) {
            testDiv.className = cls;
            if (window.getComputedStyle(testDiv).display === 'none') {
                detectedHideClass = cls;
                break;
            }
        }

        document.body.removeChild(testDiv);
        return detectedHideClass;
    }

    // Enhanced show/hide functions with class support
    function hideElement(element) {
        if (!element) return;
        
        if (element.classList.contains('uk-hidden') || 
            element.classList.contains('hidden') || 
            element.classList.contains('ice-hidden')) {
            return;
        }
        
        const hideClass = getHideClass();
        
        if (hideClass) {
            element.classList.add(hideClass);
        } else {
            element.style.display = 'none';
        }
    }
    
    function showElement(element) {
        if (!element) return;
        element.classList.remove('uk-hidden', 'hidden', 'ice-hidden');
        if (element.style.display === 'none') {
            element.style.display = '';
        }
    }

    function showError(message, autoDismiss = true) {
        if (!errorEl || !errorTextEl) return;
        errorTextEl.textContent = message;
        showElement(errorEl);
        
        if (autoDismiss) {
            setTimeout(() => hideError(), 5000); // Increased to 5s for better UX
        }
    }

    function hideError() {
        hideElement(errorEl);
    }

    function updateConnectionStatus(status, message) {
        if (!connectionStatusEl) return;
        
        connectionStatusEl.className = `init-chatbox-connection-status ${status}`;
        connectionStatusEl.querySelector('.init-chatbox-connection-text').textContent = message;
        
        if (status === 'connected') {
            showElement(connectionStatusEl);
            setTimeout(() => {
                hideElement(connectionStatusEl);
            }, 2000); // Slightly longer display
        } else {
            showElement(connectionStatusEl);
        }
    }

    function updateCharCount() {
        if (!inputMsg) return;
        
        const activeCharCountEl = charCountEl || charCountGuestEl;
        if (!activeCharCountEl) return;
        
        const current = inputMsg.value.length;
        const max = config.maxMessageLength;
        const currentEl = activeCharCountEl.querySelector('.init-chatbox-char-current');
        
        if (currentEl) {
            currentEl.textContent = current;
            
            activeCharCountEl.classList.remove('warning', 'danger');
            if (current > max * 0.9) {
                activeCharCountEl.classList.add('danger');
            } else if (current > max * 0.8) {
                activeCharCountEl.classList.add('warning');
            }
        }
    }

    function recordActivity() {
        polling.lastActivity = Date.now();
        updatePollingInterval();
    }

    // mousemove bắn ra hàng chục event/giây - chỉ cần ghi nhận hoạt động tối đa
    // 1 lần/giây là đủ chính xác cho việc điều chỉnh tần suất polling.
    let lastPassiveActivityAt = 0;

    function recordActivityThrottled() {
        const now = Date.now();
        if (now - lastPassiveActivityAt < 1000) return;
        lastPassiveActivityAt = now;
        recordActivity();
    }

    // ===== AVATAR FUNCTIONS =====

    function getFallbackAvatar(displayName) {
        if (!displayName) return '';
        
        const firstLetter = displayName.charAt(0).toUpperCase();
        const colors = [
            '#FF6B6B', '#4ECDC4', '#45B7D1', '#FFA07A', 
            '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9',
            '#F8C471', '#82E0AA', '#F1948A', '#85C1E9'
        ];
        const colorIndex = displayName.charCodeAt(0) % colors.length;
        const bgColor = colors[colorIndex];
        
        return `
            <div class="init-chatbox-avatar-fallback" style="
                width: 32px; 
                height: 32px; 
                border-radius: 50%; 
                background: ${bgColor}; 
                color: white; 
                display: flex; 
                align-items: center; 
                justify-content: center; 
                font-weight: bold; 
                font-size: 14px;
                flex-shrink: 0;
                margin-right: 8px;
                border: 2px solid white;
                box-shadow: 0 2px 4px rgba(0,0,0,0.1);
            ">
                ${escapeHTML(firstLetter)}
            </div>
        `;
    }

    function createAvatarHTML(msg) {
        if (!config.showAvatars) return '';
        
        if (msg.avatar_url && msg.avatar_url.trim()) {
            return `
                <img class="init-chatbox-avatar" 
                     src="${escapeHTML(msg.avatar_url)}" 
                     alt="${escapeHTML(msg.display_name)}"
                     loading="lazy"
                />
            `;
        } else {
            return getFallbackAvatar(msg.display_name);
        }
    }

    // ===== MESSAGE FORMATTING =====

    function formatMessageText(text) {
        // ===== Emoji-enlarge marker from server: |z ... z|
        let emojiBig = false;
        if (typeof text === 'string' && text.startsWith('|z') && text.endsWith('z|')) {
            emojiBig = true;
            text = text.slice(2, -2);
        }

        // Lấy domain hiện tại (bỏ www.)
        const currentHost = (typeof location !== 'undefined' ? location.hostname : '')
            .replace(/^www\./i, '');

        const isSameSite = (url) => {
            try {
                const u = new URL(url);
                const host = u.hostname.replace(/^www\./i, '');
                // nếu muốn cho phép subdomain, đổi thành:
                // return host === currentHost || host.endsWith('.' + currentHost);
                return host === currentHost;
            } catch {
                return false;
            }
        };

        const rules = [
            { 
                // *text* - bold (1 trong 2 đầu có khoảng trắng, không có space sát dấu)
                regex: /((?<=^|\s)\*([^\s*][^*]*?[^\s*]|\S)\*)|(\*([^\s*][^*]*?[^\s*]|\S)\*(?=\s|$))/g, 
                tag: 'strong',
                captureGroup: [2, 4]
            },
            { 
                // `em` - italic
                regex: /((?<=^|\s)`([^\s`][^`]*?[^\s`]|\S)`)|(`([^\s`][^`]*?[^\s`]|\S)`(?=\s|$))/g, 
                tag: 'em',
                captureGroup: [2, 4]
            },
            { 
                // ~text~ - del
                regex: /((?<=^|\s)~([^\s~][^~]*?[^\s~]|\S)~)|(~([^\s~][^~]*?[^\s~]|\S)~(?=\s|$))/g, 
                tag: 'del',
                captureGroup: [2, 4]
            },
            { 
                // ^text^ - mark
                regex: /((?<=^|\s)\^([^\s^][^^]*?[^\s^]|\S)\^)|(\^([^\s^][^^]*?[^\s^]|\S)\^(?=\s|$))/g, 
                tag: 'mark',
                captureGroup: [2, 4]
            },
            { 
                // _text_ - custom highlight
                regex: /((?<=^|\s)_([^\s_][^_]*?[^\s_]|\S)_)|(_([^\s_][^_]*?[^\s_]|\S)_(?=\s|$))/g, 
                tag: 'span', 
                className: 'init-fx-highlight-text',
                captureGroup: [2, 4]
            },
            { 
                // URLs (chỉ link nếu cùng domain)
                regex: /(https?:\/\/[^\s]+)/g, 
                tag: 'a', 
                attr: 'href="$1" target="_blank" rel="noopener"',
                attrGroup: 1,
                domainRestrict: true
            }
        ];

        let result = '';
        let cursor = 0;

        while (cursor < text.length) {
            let earliest = null;
            let matchedRule = null;

            for (const rule of rules) {
                rule.regex.lastIndex = cursor;
                const match = rule.regex.exec(text);
                if (match && (!earliest || match.index < earliest.index)) {
                    earliest = match;
                    matchedRule = rule;
                }
            }

            if (!earliest) {
                result += escapeHTML(text.slice(cursor));
                break;
            }

            result += escapeHTML(text.slice(cursor, earliest.index));

            // Xử lý riêng cho URL: nếu khác domain, giữ nguyên text, không bọc <a>
            if (matchedRule.tag === 'a' && matchedRule.domainRestrict) {
                const urlStr = earliest[matchedRule.attrGroup || 0] || earliest[0];
                if (!isSameSite(urlStr)) {
                    // chỉ thêm text đã escape, không link
                    result += escapeHTML(earliest[0]);
                    cursor = earliest.index + earliest[0].length;
                    continue;
                }
            }

            let inner;
            if (matchedRule.captureGroup) {
                inner = escapeHTML(
                    earliest[matchedRule.captureGroup[0]] || earliest[matchedRule.captureGroup[1]]
                );
            } else {
                // nếu không chỉ định, dùng group 1 nếu có, ngược lại lấy toàn match
                inner = escapeHTML(earliest[1] || earliest[0]);
            }

            const tag = matchedRule.tag;
            const classAttr = matchedRule.className ? ` class="${matchedRule.className}"` : '';

            let otherAttr = '';
            if (matchedRule.attr) {
                const grp = matchedRule.attrGroup || 0; // mặc định 0 = toàn match
                const repl = escapeHTML(earliest[grp] || earliest[0]);
                otherAttr = ' ' + matchedRule.attr.replace('$1', repl);
            }

            result += `<${tag}${classAttr}${otherAttr}>${inner}</${tag}>`;
            cursor = earliest.index + earliest[0].length;
        }

        injectHighlightStyleIfNeeded?.();

        // ===== HOOK: cho sticker/custom formatting
        if (typeof window.initChatEngineFormatHook === 'function') {
            result = window.initChatEngineFormatHook(result, text);
        }

        // ===== Emoji enlarge on client (server marker ưu tiên)
        if (emojiBig && !/<img\b/i.test(result)) {
            result = `<span class="uk-emoji-xlarge">${result}</span>`;
        }

        return result;
    }

    function injectHighlightStyleIfNeeded() {
        if (!document.getElementById('fx-highlight-style')) {
            const style = document.createElement('style');
            style.id = 'fx-highlight-style';
            style.textContent = `
                .init-fx-highlight-text {
                    background-image: linear-gradient(120deg, rgba(156, 255, 0, 0.7) 0, rgba(156, 255, 0, 0.7) 100%);
                    background-repeat: no-repeat;
                    background-size: 100% 0.5em;
                    background-position: 0 100%;
                }
            `;
            document.head.appendChild(style);
        }
    }

    // ===== SCROLL MANAGEMENT =====

    function isAtBottom() {
        if (!messagesEl) return true;
        const threshold = state.scrollThreshold;
        return messagesEl.scrollTop + messagesEl.clientHeight >= messagesEl.scrollHeight - threshold;
    }

    function scrollToBottom(smooth = false) {
        if (!messagesEl) return;
        
        if (smooth) {
            messagesEl.scrollTo({
                top: messagesEl.scrollHeight,
                behavior: 'smooth'
            });
        } else {
            messagesEl.scrollTop = messagesEl.scrollHeight;
        }
        state.userScrolledUp = false;
    }

    function updateLoadMoreButton(shouldShow) {
        if (!loadMoreEl || state.loadMoreButtonVisible === shouldShow) {
            return;
        }
        
        state.loadMoreButtonVisible = shouldShow;
        
        if (shouldShow) {
            showElement(loadMoreEl);
        } else {
            hideElement(loadMoreEl);
        }
    }

    // ===== POLLING SYSTEM - OPTIMIZED WITH ERROR HANDLING =====

    function calculateOptimalInterval() {
        const now = Date.now();
        const timeSinceLastActivity = now - polling.lastActivity;
        const timeSinceLastMessage = now - polling.lastMessageTime;
        
        // Hỏi file tĩnh rẻ hơn REST rất nhiều nên được phép hỏi dày hơn một chút.
        const useSignal = signalUsable();
        const minInterval = useSignal ? signal.minInterval : polling.minInterval;
        let newInterval = minInterval;

        // Apply exponential backoff on consecutive errors
        if (polling.consecutiveErrors > 0) {
            const backoffFactor = Math.pow(polling.backoffMultiplier, Math.min(polling.consecutiveErrors, 5));
            newInterval = Math.min(polling.maxInterval, polling.minInterval * backoffFactor);
        }

        // Base logic: User engagement (only if no errors)
        if (polling.consecutiveErrors === 0) {
            if (polling.isInputFocused) {
                newInterval = minInterval;
            } else if (polling.isWindowFocused && timeSinceLastActivity < 30000) {
                newInterval = minInterval + 500;
            } else if (polling.isWindowFocused) {
                newInterval = minInterval + 1000;
            } else {
                const backgroundTime = Math.min(timeSinceLastActivity, 300000);
                newInterval = minInterval + (backgroundTime / 60000) * 1000;
            }

            // Adjust based on message activity
            if (timeSinceLastMessage < 60000) {
                newInterval = Math.min(newInterval, minInterval + 500);
            } else if (timeSinceLastMessage > 300000) {
                newInterval += 1000;
            }

            // Adjust based on empty fetch results
            if (polling.consecutiveEmptyFetches > 0) {
                newInterval += polling.consecutiveEmptyFetches * 300;
            }

            // NEW: Chatbox ngoài viewport (trang vẫn active, không phải tab ẩn) => user
            // gần như chắc chắn không đang nhìn chatbox, giãn xa hơn cả maxInterval thường,
            // trừ khi đang gõ (isInputFocused đã return sớm ở nhánh trên nên không bị ảnh hưởng)
            if (!polling.isInViewport) {
                newInterval = Math.max(newInterval, polling.viewportMaxInterval);
            } else if (useSignal && polling.isWindowFocused) {
                newInterval = Math.min(newInterval, signal.maxVisibleInterval);
            }
        }

        // Network status adjustment
        if (!polling.isOnline) {
            newInterval = polling.maxInterval;
        }

        // Trần interval động: cao hơn khi chatbox ngoài viewport, ngược lại giữ nguyên maxInterval
        const effectiveMaxInterval = (!polling.isInViewport && polling.consecutiveErrors === 0)
            ? Math.max(polling.maxInterval, polling.viewportMaxInterval)
            : polling.maxInterval;

        return Math.max(minInterval, Math.min(effectiveMaxInterval, Math.round(newInterval)));
    }

    function updatePollingInterval() {
        const idleTime = Date.now() - polling.lastActivity;
        const shouldPause = !polling.isWindowFocused && !polling.isInputFocused && idleTime > polling.pauseAfter;

        if (shouldPause) {
            if (!polling.isPaused) {
                polling.isPaused = true;
                if (polling.timer) {
                    clearInterval(polling.timer);
                    polling.timer = null;
                }
                console.debug('Polling paused after', Math.round(idleTime / 1000), 's inactivity');
            }
            return;
        }

        const wasPaused = polling.isPaused;
        polling.isPaused = false;

        const newInterval = calculateOptimalInterval();

        if (wasPaused || newInterval !== polling.interval || !polling.timer) {
            polling.interval = newInterval;
            startPolling();
        }
    }

    function startPolling() {
        if (polling.timer) clearInterval(polling.timer);
        polling.timer = setInterval(checkNewMessages, polling.interval);
    }

    // ===== TITLE NOTIFICATIONS =====

    function startTitleBlink() {
        if (titleNotification.blinkTimer || polling.isWindowFocused) return;
        
        titleNotification.blinkTimer = setInterval(() => {
            titleNotification.blinkState = !titleNotification.blinkState;
            document.title = titleNotification.blinkState 
                ? (config.i18n.new_message_title || 'New message in the chat!') 
                : titleNotification.originalTitle;
        }, 2000);
    }
    
    function stopTitleBlink() {
        if (titleNotification.blinkTimer) {
            clearInterval(titleNotification.blinkTimer);
            titleNotification.blinkTimer = null;
            titleNotification.blinkState = false;
            document.title = titleNotification.originalTitle;
        }
    }

    // ===== MESSAGE FUNCTIONS WITH TIMESTAMP UPDATES =====

    function createMessageElement(msg, isCurrentUser = false) {
        const div = document.createElement('div');
        div.className = `init-chatbox-message ${isCurrentUser ? 'current-user' : ''} ${msg.user_type || 'guest'}-user`;
        div.dataset.messageId = msg.id;
        if (msg.user_id && parseInt(msg.user_id, 10) > 0) {
            div.dataset.userId = String(parseInt(msg.user_id, 10));
        }

        // Mốc thời gian (ms) của tin nhắn: dùng để gom nhóm theo thời gian (divider
        // giữa khung chat) và hiển thị tooltip khi di chuột / chạm vào tin nhắn.
        const messageTs = getMessageTimeMs(msg);
        if (!isNaN(messageTs)) {
            div.dataset.ts = String(messageTs);
        }

        const avatarHTML = createAvatarHTML(msg);
        const displayName = `<span class="init-chatbox-author">${escapeHTML(msg.display_name)}</span>`;
        const messageText = `<div class="init-chatbox-text">${formatMessageText(msg.message)}</div>`;

        div.innerHTML = `
            <div class="init-chatbox-message-header">
                <div class="init-chatbox-meta">
                    ${avatarHTML}
                    <div class="init-chatbox-meta-content">
                        <div class="init-chatbox-meta-name">${displayName}</div>
                    </div>
                </div>
            </div>
            <div class="init-chatbox-message-body">
                ${messageText}
            </div>
        `;

        const textContainer = div.querySelector('.init-chatbox-text');
        if (textContainer) {
            applyFXInMessageContainer(textContainer);
        }

        // ===== THÊM HOOK TẠI ĐÂY =====
        // Hook để theme có thể xử lý message element sau khi tạo
        if (typeof window.initChatEngineMessageElementHook === 'function') {
            window.initChatEngineMessageElementHook(div, msg, isCurrentUser);
        }

        return div;
    }

    // ===== SMART TIME GROUPING + TOOLTIP (1.4.0) =====
    // Giống Messenger: thời gian KHÔNG hiện ở từng tin nhắn nữa. Chỉ khi tin nhắn
    // cách tin trước một khoảng (hoặc sang ngày mới) thì mới chèn 1 dòng thời gian
    // ở giữa khung chat. Thời gian chính xác của từng tin nằm trong tooltip.
    // Tất cả tính ở client từ created_at_iso, không tốn thêm request.
    const TIME_GROUP_GAP_MS = 30 * 60 * 1000; // cách >= 30 phút mới hiện mốc giờ mới

    const timeLocale = (document.documentElement.lang || '').trim() || undefined;

    // Locale lấy từ <html lang> của site; không hợp lệ thì dùng locale mặc định của trình duyệt.
    function safeIntl(factory) {
        try {
            return factory(timeLocale);
        } catch (err) {
            try { return factory(undefined); } catch (err2) { return null; }
        }
    }

    const fmtTimeOnly = safeIntl((l) => new Intl.DateTimeFormat(l, { hour: '2-digit', minute: '2-digit' }));
    const fmtWeekday = safeIntl((l) => new Intl.DateTimeFormat(l, { weekday: 'short' }));
    const fmtDayMonth = safeIntl((l) => new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short' }));
    const fmtDayMonthYear = safeIntl((l) => new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short', year: 'numeric' }));
    const fmtFull = safeIntl((l) => new Intl.DateTimeFormat(l, { dateStyle: 'medium', timeStyle: 'short' }));
    const fmtRelativeDay = safeIntl((l) => new Intl.RelativeTimeFormat(l, { numeric: 'auto' }));

    function capitalize(str) {
        return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
    }

    function getMessageTimeMs(msg) {
        let raw = msg.created_at_iso || msg.created_at || '';
        if (!raw) return NaN;
        // Fallback created_at dạng "YYYY-MM-DD HH:MM:SS" (không có timezone) - Safari
        // cần chữ "T" ở giữa mới parse được.
        if (typeof raw === 'string' && raw.indexOf('T') === -1) {
            raw = raw.replace(' ', 'T');
        }
        return new Date(raw).getTime();
    }

    function startOfDayMs(date) {
        return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    }

    function isSameDay(aMs, bMs) {
        return startOfDayMs(new Date(aMs)) === startOfDayMs(new Date(bMs));
    }

    // Nhãn giữa khung chat: "Hôm nay, 14:05" / "Hôm qua, 09:30" / "T2 08:15" / "12 thg 10, 20:00"
    function formatDividerTime(ms) {
        const d = new Date(ms);
        const time = fmtTimeOnly ? fmtTimeOnly.format(d) : d.toLocaleTimeString();
        const dayDiff = Math.round((startOfDayMs(new Date()) - startOfDayMs(d)) / 86400000);

        if (dayDiff === 0 || dayDiff === 1) {
            if (fmtRelativeDay) {
                return `${capitalize(fmtRelativeDay.format(-dayDiff, 'day'))}, ${time}`;
            }
            return time;
        }
        if (dayDiff > 1 && dayDiff < 7 && fmtWeekday) {
            return `${capitalize(fmtWeekday.format(d))} ${time}`;
        }
        const sameYear = d.getFullYear() === new Date().getFullYear();
        const dayPart = sameYear
            ? (fmtDayMonth ? fmtDayMonth.format(d) : d.toLocaleDateString())
            : (fmtDayMonthYear ? fmtDayMonthYear.format(d) : d.toLocaleDateString());
        return `${dayPart}, ${time}`;
    }

    // Thời gian đầy đủ trong tooltip: "16 thg 11, 2026 12:49"
    function formatFullTime(ms) {
        const d = new Date(ms);
        return fmtFull ? fmtFull.format(d) : d.toLocaleString();
    }

    function isMessageEl(el) {
        return !!el && el.classList && el.classList.contains('init-chatbox-message');
    }

    function isDividerEl(el) {
        return !!el && el.classList && el.classList.contains('init-chatbox-time-divider');
    }

    function getPrevMessageEl(el) {
        let node = el.previousElementSibling;
        while (node && !isMessageEl(node)) node = node.previousElementSibling;
        return node;
    }

    function getNextMessageEl(el) {
        let node = el.nextElementSibling;
        while (node && !isMessageEl(node)) node = node.nextElementSibling;
        return node;
    }

    function needsTimeDivider(prevTs, ts) {
        if (isNaN(ts)) return false;
        if (prevTs === null) return true;            // tin đầu tiên đang hiển thị
        if (isNaN(prevTs)) return false;
        return (ts - prevTs) >= TIME_GROUP_GAP_MS || !isSameDay(prevTs, ts);
    }

    // Chèn / bỏ dòng thời gian ngay phía trên 1 tin nhắn, tùy theo tin nhắn liền trước nó.
    function syncTimeDivider(messageEl) {
        if (!config.showTimestamps || !messageEl || !messageEl.parentNode) return;

        const ts = parseFloat(messageEl.dataset.ts);
        const prev = getPrevMessageEl(messageEl);
        const prevTs = prev ? parseFloat(prev.dataset.ts) : null;
        const need = needsTimeDivider(prevTs, ts);

        const before = messageEl.previousElementSibling;
        const existing = isDividerEl(before) ? before : null;

        if (need && !existing) {
            const divider = document.createElement('div');
            divider.className = 'init-chatbox-time-divider';
            divider.dataset.ts = String(ts);
            divider.textContent = formatDividerTime(ts);
            messageEl.parentNode.insertBefore(divider, messageEl);
        } else if (!need && existing) {
            existing.remove();
        }
    }

    // Làm mới nhãn ("Hôm nay" -> "Hôm qua" khi qua ngày) mỗi 60s.
    function refreshVisibleTimestamps() {
        if (!config.showTimestamps || !messagesListEl) return;

        messagesListEl.querySelectorAll('.init-chatbox-time-divider[data-ts]').forEach(el => {
            const ts = parseFloat(el.getAttribute('data-ts'));
            if (!isNaN(ts)) el.textContent = formatDividerTime(ts);
        });
    }

    setInterval(refreshVisibleTimestamps, 60000);

    // ----- Custom tooltip (thời gian chính xác của từng tin nhắn) -----
    const tooltip = {
        el: null,
        body: null,
        hideTimer: null
    };

    function ensureTooltipEl() {
        if (tooltip.el) return tooltip.el;
        const el = document.createElement('div');
        el.className = 'init-chatbox-tooltip';
        el.setAttribute('role', 'tooltip');
        root.appendChild(el);
        tooltip.el = el;
        return el;
    }

    // Ưu tiên hiện ngay cạnh bubble (phía còn nhiều chỗ hơn) như Messenger, không che
    // tên người gửi; bubble quá dài / không đủ chỗ hai bên thì hiện phía trên (hoặc dưới).
    function positionTooltip(body) {
        const tip = tooltip.el;
        if (!tip || !body) return;

        const rootRect = root.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        const areaRect = messagesEl ? messagesEl.getBoundingClientRect() : rootRect;
        const offX = rootRect.left + root.clientLeft;
        const offY = rootRect.top + root.clientTop;
        const rootW = root.clientWidth;
        const tw = tip.offsetWidth;
        const th = tip.offsetHeight;
        const gap = 10;
        const edge = 8;

        const spaceRight = (offX + rootW) - bodyRect.right;
        const spaceLeft = bodyRect.left - offX;
        const needed = tw + gap + edge;

        const clampY = (y) => Math.max(areaRect.top - offY, Math.min(areaRect.bottom - offY - th, y));
        // Cố định theo bubble (canh giữa), KHÔNG chạy theo con trỏ chuột.
        const pointerY = bodyRect.top + bodyRect.height / 2;
        const pointerX = bodyRect.left + bodyRect.width / 2;

        let place;
        let x;
        let y;

        if (Math.max(spaceRight, spaceLeft) >= needed) {
            place = spaceRight >= spaceLeft ? 'right' : 'left';
            x = place === 'right'
                ? bodyRect.right - offX + gap
                : bodyRect.left - offX - gap - tw;
            y = clampY(pointerY - offY - th / 2);
            tip.style.setProperty('--init-chat-tip-arrow-y', Math.round(Math.max(10, Math.min(th - 10, pointerY - offY - y))) + 'px');
        } else {
            place = 'top';
            y = bodyRect.top - offY - th - gap;
            if (bodyRect.top - th - gap < areaRect.top) {
                place = 'bottom';
                y = bodyRect.bottom - offY + gap;
            }
            y = clampY(y);
            x = Math.max(edge, Math.min(rootW - tw - edge, pointerX - offX - tw / 2));
            tip.style.setProperty('--init-chat-tip-arrow-x', Math.round(Math.max(12, Math.min(tw - 12, pointerX - offX - x))) + 'px');
        }

        tip.style.left = Math.round(x) + 'px';
        tip.style.top = Math.round(y) + 'px';
        tip.setAttribute('data-place', place);
    }

    function showTooltip(body) {
        if (!config.showTimestamps || !body) return;
        const msgEl = body.closest('.init-chatbox-message');
        const ts = msgEl ? parseFloat(msgEl.dataset.ts) : NaN;
        if (isNaN(ts)) return;

        clearTimeout(tooltip.hideTimer);
        const tip = ensureTooltipEl();
        tip.textContent = formatFullTime(ts);
        tooltip.body = body;
        tip.classList.add('is-visible');
        positionTooltip(body);
    }

    function hideTooltip() {
        clearTimeout(tooltip.hideTimer);
        tooltip.body = null;
        if (tooltip.el) tooltip.el.classList.remove('is-visible');
    }

    function bindTooltipEvents() {
        if (!messagesListEl) return;

        const bodyFrom = (target) => {
            const body = target && target.closest ? target.closest('.init-chatbox-message-body') : null;
            return body && messagesListEl.contains(body) ? body : null;
        };

        messagesListEl.addEventListener('mouseover', (e) => {
            const body = bodyFrom(e.target);
            if (!body || (e.relatedTarget && body.contains(e.relatedTarget))) return;
            showTooltip(body);
        });

        messagesListEl.addEventListener('mouseout', (e) => {
            const body = bodyFrom(e.target);
            if (!body || (e.relatedTarget && body.contains(e.relatedTarget))) return;
            hideTooltip();
        });

        // Thiết bị cảm ứng (không có hover): chạm vào tin nhắn để xem giờ, tự ẩn sau 2.5s.
        messagesListEl.addEventListener('click', (e) => {
            if (!window.matchMedia || !window.matchMedia('(hover: none)').matches) return;
            const body = bodyFrom(e.target);
            if (!body) return;
            if (tooltip.body === body) {
                hideTooltip();
                return;
            }
            showTooltip(body);
            tooltip.hideTimer = setTimeout(hideTooltip, 2500);
        });

        document.addEventListener('click', (e) => {
            if (tooltip.body && !bodyFrom(e.target)) hideTooltip();
        });

        if (messagesEl) {
            messagesEl.addEventListener('scroll', hideTooltip, { passive: true });
        }
    }

    bindTooltipEvents();

    function appendMessage(msg, shouldScroll = true) {
        if (!messagesListEl) return;

        // Check if message already exists (tránh duplicate khi poll trả trùng)
        const existingMessage = messagesListEl.querySelector(`[data-message-id="${msg.id}"]`);
        if (existingMessage) {
            return;
        }

        const isCurrentUser = msg.is_current_user || 
            (config.currentUser && msg.display_name === config.currentUser) ||
            (!config.currentUser && msg.display_name === state.guestName);
            
        const messageEl = createMessageElement(msg, isCurrentUser);
        messagesListEl.appendChild(messageEl);
        syncTimeDivider(messageEl);

        // Update cache
        state.messageCache.set(msg.id, msg);

        const id = parseInt(msg.id);
        state.lastMessageId = Math.max(state.lastMessageId, id);
        if (state.firstMessageId === null || id < state.firstMessageId) {
            state.firstMessageId = id;
        }

        if (loadingEl) {
            hideElement(loadingEl);
        }

        if (shouldScroll && (!state.userScrolledUp || isAtBottom())) {
            scrollToBottom(true);
        }

        if (config.enableSounds && !isCurrentUser && !polling.isWindowFocused) {
            playNotificationSound();
        }
    }

    function prependMessage(msg) {
        if (!messagesListEl) return;

        // Check if message already exists
        const existingMessage = messagesListEl.querySelector(`[data-message-id="${msg.id}"]`);
        if (existingMessage) {
            return;
        }

        const isCurrentUser = msg.is_current_user || 
            (config.currentUser && msg.display_name === config.currentUser) ||
            (!config.currentUser && msg.display_name === state.guestName);
            
        const messageEl = createMessageElement(msg, isCurrentUser);
        messagesListEl.insertBefore(messageEl, messagesListEl.firstChild);
        syncTimeDivider(messageEl);
        // Tin cũ trước đó từng là tin đầu (có mốc giờ riêng) - xét lại theo tin vừa chèn.
        syncTimeDivider(getNextMessageEl(messageEl));

        // Update cache
        state.messageCache.set(msg.id, msg);

        const id = parseInt(msg.id);
        if (state.firstMessageId === null || id < state.firstMessageId) {
            state.firstMessageId = id;
        }
    }

    // ===== NOTIFICATION FUNCTIONS =====

    function playNotificationSound() {
        try {
            const audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const oscillator = audioContext.createOscillator();
            const gainNode = audioContext.createGain();
            
            oscillator.connect(gainNode);
            gainNode.connect(audioContext.destination);
            
            oscillator.frequency.value = 800;
            oscillator.type = 'sine';
            
            gainNode.gain.setValueAtTime(0.1, audioContext.currentTime);
            gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.1);
            
            oscillator.start(audioContext.currentTime);
            oscillator.stop(audioContext.currentTime + 0.1);
        } catch (error) {
            console.debug('Could not play notification sound:', error);
        }
    }

    function showBrowserNotification(title, body, icon) {
        if (!config.enableNotifications || !('Notification' in window) || Notification.permission !== 'granted') {
            return;
        }

        try {
            const notification = new Notification(title, {
                body: body,
                icon: icon || InitChatEngineData.favicon,
                badge: InitChatEngineData.favicon,
                tag: 'init-chat-engine',
                renotify: true
            });

            notification.onclick = function() {
                window.focus();
                notification.close();
            };

            setTimeout(() => notification.close(), 5000);
        } catch (error) {
            console.debug('Could not show notification:', error);
        }
    }

    // ===== ENHANCED FETCH FUNCTIONS WITH REQUEST MANAGEMENT =====

    // ----- File báo hiệu (1.4.4) -----

    function signalUsable() {
        return !!signal.url && Date.now() >= signal.offUntil;
    }

    // Bỏ dùng file. remember: file sai (không chỉ lỗi tạm thời) -> nhớ 1 ngày để các trang sau
    // không phải tự phát hiện lại từ đầu.
    function turnOffSignal(ms, remember) {
        signal.offUntil = Date.now() + ms;
        signal.suspect = '';
        signal.fails = 0;
        signal.proven = false;
        if (remember) {
            try {
                localStorage.setItem(signal.storageKey, String(signal.offUntil));
            } catch (e) { /* localStorage bị chặn */ }
        }
        console.debug('Chat signal file is not used for now, asking REST directly');
    }

    // Nhận URL + token từ GET /messages. Token này được server đọc TRƯỚC khi đọc DB.
    function adoptSignal(data, token) {
        signal.lastRest = Date.now();

        const info = data && data.signal;
        if (!info || !info.url || !info.v) {
            // Server không dùng file (đã tắt / không ghi được).
            if (!token) signal.url = '';
            return;
        }

        if (!signal.url) {
            try {
                const url = new URL(info.url, window.location.href);
                // http/https lệch nhau sau proxy: theo trang đang mở. Khác tên miền (www, CDN): không dùng.
                if (url.hostname === window.location.hostname) {
                    url.protocol = window.location.protocol;
                }
                if (url.origin === window.location.origin) {
                    signal.url = url.href;
                    signal.offUntil = Math.max(signal.offUntil, parseInt(localStorage.getItem(signal.storageKey), 10) || 0);
                }
            } catch (e) {
                signal.url = '';
            }
        }

        signal.time = Math.max(signal.time, Number(info.t) || 0);
        signal.ack = token || String(info.v);
    }

    function readSignal() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), signal.timeout);
        // Tham số luôn khác nhau + no-store: không cache nào (trình duyệt, CDN) trả bản cũ được.
        const url = withQuery(signal.url, 't=' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));

        return fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
            .then(response => {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.json();
            })
            .then(value => {
                if (!value || typeof value.v !== 'string' || !value.v) throw new Error('Bad signal file');
                return { v: value.v, id: parseInt(value.i, 10) || 0, time: Number(value.t) || 0 };
            })
            .finally(() => clearTimeout(timer));
    }

    // Bao lâu thì hỏi REST 1 lần dù file không đổi.
    function safetyInterval() {
        // "Người đã xem" được gửi / nhận qua REST nên cần hỏi dày hơn khi khung chat đang được xem.
        if (seenState.enabled && seenState.authPoll && !document.hidden && polling.isInViewport) {
            if (seenState.seenId > seenState.sentId) return 3000; // vừa xem tin mới: báo sớm
            return Date.now() - polling.lastMessageTime < 60000 ? 5000 : 30000;
        }
        return signal.proven ? 60000 : 30000;
    }

    // Lượt kiểm tra định kỳ: file trước, REST sau (khi cần).
    function checkNewMessages() {
        if (state.pendingRequests.size > 0 || signal.busy) return;

        if (!signalUsable()) {
            fetchNewMessages();
            return;
        }

        updateSeenPosition();
        const knownTime = signal.time;
        const due = Date.now() - signal.lastRest >= safetyInterval();
        signal.busy = true;

        readSignal().then(value => {
            signal.busy = false;
            signal.fails = 0;

            // Bản cũ hơn điều server đã nói (chừa 5 giây cho nhiều request ghi cùng lúc), hoặc vẫn
            // không đổi sau khi REST đã có tin mới: có lớp cache nào đó đang giữ bản cũ.
            if ((value.time && value.time < knownTime - 5000) || (signal.suspect && signal.suspect === value.v)) {
                turnOffSignal(24 * 60 * 60 * 1000, true);
                fetchNewMessages();
                return;
            }
            signal.suspect = '';

            if (due || value.v !== signal.ack) {
                fetchNewMessages(value);
                return;
            }

            // Không có gì mới: xong, không chạm tới WordPress.
            polling.consecutiveEmptyFetches++;
            updatePollingInterval();
        }).catch(() => {
            signal.busy = false;
            signal.fails++;
            if (signal.fails >= 2) turnOffSignal(5 * 60 * 1000, false);
            fetchNewMessages();
        });
    }

    // Cần lấy tin NGAY (vd: vừa gửi xong). Đang có request chạy thì xếp hàng, không bỏ qua: request
    // đó có thể đã đọc DB trước khi tin được lưu.
    function fetchNow() {
        if (state.pendingRequests.size > 0) {
            state.refetchQueued = true;
            return;
        }
        fetchNewMessages();
    }

    function runQueuedFetch() {
        if (!state.refetchQueued || state.pendingRequests.size > 0) return;
        state.refetchQueued = false;
        setTimeout(fetchNow, 0);
    }

    // value: nội dung file báo hiệu đọc được ngay trước đó (không có khi gọi thẳng).
    function fetchNewMessages(value) {
        // Prevent multiple concurrent fetch requests
        if (state.pendingRequests.size > 0) {
            console.debug('Skipping fetch - request already in progress');
            return;
        }

        const signalValue = value && value.v ? value : null;
        const afterId = state.lastMessageId;

        updateSeenPosition();
        const seenSent = seenState.seenId;
        const url = withRoom(withQuery(config.fetchUrl, `after_id=${afterId}` + (state.catchingUp ? '&limit=50' : '') + seenQuery()));
        const { promise } = createManagedRequest(url, seenRequestOptions(), 'fetch');
        
        promise
            .then(response => isSeenNonceFailure(response).then(failed => {
                if (failed) {
                    // Nonce cũ (page cache): bỏ nonce, poll lại ngay như khách.
                    disableSeenAuth();
                    setTimeout(fetchNow, 0);
                    return null;
                }
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                return response.json();
            }))
            .then(data => {
                if (!data) return;
                handlePinnedFromResponse(data);
                applySeen(data.seen);
                seenState.sentId = Math.max(seenState.sentId, seenSent);
                if (window._initChatPinHandleResponse) window._initChatPinHandleResponse(data);
                // Reset error counters on success
                polling.consecutiveErrors = 0;
                state.retryCount = 0;

                // Handle connection restoration
                if (state.connectionLost) {
                    state.connectionLost = false;
                    updateConnectionStatus('connected', config.i18n.connected || 'Connected');
                }

                const previousAck = signal.ack;

                if (data.success && data.messages && data.messages.length > 0) {
                    polling.consecutiveEmptyFetches = 0;
                    polling.lastMessageTime = Date.now();
                    
                    const wasAtBottom = isAtBottom();

                    // Phòng đang trống (after_id = 0): server trả mới -> cũ, luôn xếp lại cũ -> mới.
                    data.messages.sort((a, b) => parseInt(a.id, 10) - parseInt(b.id, 10));
                    const emptyEl = messagesListEl && messagesListEl.querySelector('.init-chatbox-empty');
                    if (emptyEl) emptyEl.remove();

                    // Append new messages (timestamp "x phút trước" được refresh
                    // định kỳ ở client bởi refreshVisibleTimestamps(), không cần server trả kèm)
                    data.messages.forEach(msg => {
                        appendMessage(msg, false);
                    });
                    scheduleRenderSeen();
                    
                    if (wasAtBottom || !state.userScrolledUp) {
                        scrollToBottom(true);
                    }
                    
                    // Show notification if window is not focused
                    if (!polling.isWindowFocused) {
                        startTitleBlink();
                        
                        const lastMessage = data.messages[data.messages.length - 1];
                        showBrowserNotification(
                            config.i18n.new_message_title || 'New message',
                            `${lastMessage.display_name}: ${lastMessage.message.substring(0, 50)}${lastMessage.message.length > 50 ? '...' : ''}`,
                            lastMessage.avatar_url
                        );
                    }
                } else {
                    polling.consecutiveEmptyFetches++;
                }

                // Còn tin chưa lấy hết (vd: máy vừa thức dậy) -> lấy tiếp ngay.
                state.catchingUp = afterId > 0 && !!data.has_more && state.lastMessageId > afterId;

                // File báo tin có ID mà REST chưa thấy (vd: DB phụ chưa kịp đồng bộ): chưa xác nhận
                // token, lượt sau hỏi lại (tối đa 5 lần).
                const missing = !!signalValue && signalValue.id > state.lastMessageId;
                signal.idRetries = missing ? signal.idRetries + 1 : 0;

                if ((missing && signal.idRetries <= 5) || state.catchingUp) {
                    adoptSignal(data, previousAck || '-');
                } else {
                    adoptSignal(data, signalValue ? signalValue.v : '');
                    if (signalValue && data.messages && data.messages.length > 0) {
                        if (signalValue.v === previousAck) {
                            signal.suspect = signalValue.v; // file "không đổi" mà lại có tin: lượt sau xét lại
                        } else {
                            signal.proven = true;
                        }
                    }
                }

                if (state.catchingUp) state.refetchQueued = true;
                
                updatePollingInterval();
                runQueuedFetch();
            })
            .catch(error => {
                console.error('Fetch error:', error);
                
                if (error.message !== 'Request aborted') {
                    polling.consecutiveErrors++;
                    polling.consecutiveEmptyFetches++;
                    
                    // Show connection error only after multiple failures
                    if (polling.consecutiveErrors >= 3 && !state.connectionLost) {
                        state.connectionLost = true;
                        updateConnectionStatus('reconnecting', config.i18n.connection_lost || 'Connection lost. Trying to reconnect...');
                    }
                    
                    // Implement retry with exponential backoff
                    if (state.retryCount < state.maxRetries) {
                        state.retryCount++;
                        const retryDelay = state.retryDelay * Math.pow(2, state.retryCount - 1);
                        setTimeout(() => {
                            if (polling.consecutiveErrors > 0) { // Only retry if still having errors
                                fetchNewMessages();
                            }
                        }, retryDelay);
                    }
                }
                
                updatePollingInterval();
                runQueuedFetch();
            });
    }

    function fetchOlderMessages() {
        if (state.isLoadingHistory || !state.hasMoreHistory || state.firstMessageId === null) return;
        
        // Abort any existing load more requests
        abortPendingRequests('loadMore');
        
        state.isLoadingHistory = true;
        
        if (loadMoreBtn) {
            loadMoreBtn.disabled = true;
            loadMoreBtn.textContent = config.i18n.loading || 'Loading...';
        }

        const scrollHeightBefore = messagesEl.scrollHeight;
        const scrollTopBefore = messagesEl.scrollTop;

        const url = withRoom(withQuery(config.fetchUrl, `before_id=${state.firstMessageId}&limit=15`));
        const { promise } = createManagedRequest(url, {}, 'loadMore');

        promise
            .then(response => response.json())
            .then(data => {
                if (data.success && data.messages && data.messages.length > 0) {
                    data.messages.forEach(prependMessage);
                    scheduleRenderSeen();
                    
                    // Maintain scroll position after prepending
                    requestAnimationFrame(() => {
                        const scrollHeightAfter = messagesEl.scrollHeight;
                        const scrollDiff = scrollHeightAfter - scrollHeightBefore;
                        messagesEl.scrollTop = scrollTopBefore + scrollDiff;
                    });
                    
                    if (!data.has_more) {
                        state.hasMoreHistory = false;
                        updateLoadMoreButton(false);
                    } else {
                        updateLoadMoreButton(false);
                    }
                } else {
                    state.hasMoreHistory = false;
                    updateLoadMoreButton(false);
                }
            })
            .catch(error => {
                if (error.message !== 'Request aborted') {
                    console.error('Load more error:', error);
                    showError(config.i18n.network_error || 'Failed to load messages');
                }
            })
            .finally(() => {
                state.isLoadingHistory = false;
                if (loadMoreBtn) {
                    loadMoreBtn.disabled = false;
                    loadMoreBtn.textContent = config.i18n.load_more || 'Load older messages';
                }
                runQueuedFetch();
            });
    }

    // ===== MESSAGE SENDING - ENHANCED WITH REQUEST MANAGEMENT =====

    function sendMessage(e) {
        e.preventDefault();

        // Abort any pending send requests to prevent duplicates
        abortPendingRequests('send');

        const now = Date.now();
        if (state.isSending) {
            showError(config.i18n.send_failed || 'Message already being sent');
            return;
        }
        
        if (now - state.lastSendTime < state.sendCooldown) {
            const remainingTime = Math.ceil((state.sendCooldown - (now - state.lastSendTime)) / 1000);
            showError(`${config.i18n.rate_limit_exceeded || 'Please slow down'} (${remainingTime}s)`);
            return;
        }

        const message = inputMsg.value.trim();
        const display_name = config.currentUser || state.guestName;

        if (!message) {
            showError(config.i18n.missing_name || 'Message cannot be empty');
            return;
        }

        if (message.length > config.maxMessageLength) {
            showError(config.i18n.message_too_long || 'Message is too long');
            return;
        }

        if (!display_name) {
            showError(config.i18n.missing_name || 'Display name is required');
            return;
        }

        // Set sending state
        state.isSending = true;
        state.lastSendTime = now;
        inputMsg.disabled = true;

        // Visual feedback
        const submitBtn = formEl.querySelector('button[type="submit"], input[type="submit"]');
        const submitTextEl = submitBtn ? submitBtn.querySelector('.init-chatbox-submit-text') : null;
        let originalText = '';
        
        if (submitBtn) {
            submitBtn.disabled = true;
            if (submitTextEl) {
                originalText = submitTextEl.textContent;
                submitTextEl.textContent = config.i18n.loading || 'Sending...';
            }
            
            setTimeout(() => {
                submitBtn.disabled = false;
                if (submitTextEl) {
                    submitTextEl.textContent = originalText;
                }
            }, state.sendCooldown);
        }

        const postMessage = () => {
            const headers = { 'Content-Type': 'application/json' };
            if (InitChatEngineData.nonce) headers['X-WP-Nonce'] = InitChatEngineData.nonce;

            return createManagedRequest(config.sendUrl, {
                method: 'POST',
                headers: headers,
                body: JSON.stringify({ message, display_name, room: config.room, room_token: config.roomToken })
            }, 'send').promise;
        };

        postMessage()
            // Nonce hết hạn (tab mở hơn 1 ngày, page cache): WordPress từ chối TRƯỚC khi lưu tin nên
            // gửi lại 1 lần là an toàn, không bao giờ bị trùng.
            .then(response => isNonceFailure(response).then(failed => {
                if (!failed) return response;
                return refreshNonce().then(ok => ok ? postMessage() : response);
            }))
            .then(response => {
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                return response.json();
            })
            .then(data => {
                if (data.success) {
                    inputMsg.value = '';
                    updateCharCount();

                    // Remove empty state if exists
                    const emptyDiv = messagesListEl.querySelector('.init-chatbox-empty');
                    if (emptyDiv) {
                        emptyDiv.remove();
                    }

                    // Reset polling to fastest speed after sending
                    polling.consecutiveEmptyFetches = 0;
                    polling.consecutiveErrors = 0;
                    polling.lastMessageTime = Date.now();
                    recordActivity();

                    // Immediate fetch new messages instead of waiting for polling
                    setTimeout(fetchNow, 100);

                    // Auto-focus input after successful send
                    setTimeout(() => inputMsg.focus(), 50);
                } else {
                    throw new Error(data.message || 'Send failed');
                }
            })
            .catch(error => {
                if (error.message !== 'Request aborted') {
                    console.error('Send error:', error);
                    
                    let errorMessage = config.i18n.send_failed || 'Failed to send message';
                    if (error.message.includes('429')) {
                        errorMessage = config.i18n.rate_limit_exceeded || 'You are sending messages too quickly';
                    } else if (error.message.includes('400')) {
                        errorMessage = config.i18n.message_blocked || 'Message was blocked';
                    }
                    
                    showError(errorMessage);
                }
            })
            .finally(() => {
                state.isSending = false;
                inputMsg.disabled = false;
            });
    }

    function isNonceFailure(response) {
        if (response.status !== 403) return Promise.resolve(false);
        return response.clone().json()
            .then(body => !!(body && body.code === 'rest_cookie_invalid_nonce'))
            .catch(() => false);
    }

    // Lấy nonce mới. Khách không cần nonce: bỏ hẳn, server kiểm tra như khách bình thường.
    function refreshNonce() {
        if (!parseInt(InitChatEngineData.current_user_id, 10)) {
            InitChatEngineData.nonce = '';
            return Promise.resolve(true);
        }
        if (!InitChatEngineData.ajax_url) return Promise.resolve(false);

        return fetch(withQuery(InitChatEngineData.ajax_url, 'action=rest-nonce'), { credentials: 'same-origin', cache: 'no-store' })
            .then(response => response.ok ? response.text() : '')
            .then(text => {
                const nonce = text.trim();
                if (!/^[a-f0-9]{10}$/i.test(nonce)) return false; // đã đăng xuất
                InitChatEngineData.nonce = nonce;
                return true;
            })
            .catch(() => false);
    }

    // ===== NETWORK STATUS MONITORING =====

    function handleOnlineStatus() {
        polling.isOnline = navigator.onLine;
        
        if (polling.isOnline) {
            polling.consecutiveErrors = 0;
            if (state.connectionLost) {
                updateConnectionStatus('connected', config.i18n.connected || 'Back online');
                state.connectionLost = false;
                // Immediate fetch when back online
                setTimeout(fetchNow, 500);
            }
        } else {
            state.connectionLost = true;
            updateConnectionStatus('offline', config.i18n.offline || 'No internet connection');
        }
        
        updatePollingInterval();
    }

    // ===== EVENT LISTENERS =====

    // Network status events
    window.addEventListener('online', handleOnlineStatus);
    window.addEventListener('offline', handleOnlineStatus);

    // Window focus/blur events
    window.addEventListener('focus', () => {
        polling.isWindowFocused = true;
        polling.consecutiveEmptyFetches = 0;
        polling.consecutiveErrors = Math.max(0, polling.consecutiveErrors - 1); // Reduce error count on focus
        stopTitleBlink();
        recordActivity();

        // Nếu polling đang bị pause hẳn (do tab ẩn quá lâu), fetch ngay và resume interval
        if (polling.isPaused) {
            setTimeout(checkNewMessages, 200);
        }
    });

    window.addEventListener('blur', () => {
        polling.isWindowFocused = false;
        updatePollingInterval();
    });

    // Page visibility API
    if (document.hidden !== undefined) {
        document.addEventListener('visibilitychange', () => {
            polling.isWindowFocused = !document.hidden;
            if (polling.isWindowFocused) {
                polling.consecutiveEmptyFetches = 0;
                polling.consecutiveErrors = Math.max(0, polling.consecutiveErrors - 1);
                stopTitleBlink();
                recordActivity();
                // Quick fetch when tab becomes visible
                setTimeout(checkNewMessages, 200);
            } else {
                updatePollingInterval();
            }
        });
    }

    // NEW: Viewport visibility (IntersectionObserver) - chatbox có thể nằm ở cuối trang
    // dài, tab vẫn active/focus nhưng user đang đọc chỗ khác => vẫn nên giãn polling xa
    // hơn thay vì chỉ dựa vào document.hidden (vốn chỉ biết tab ẩn/hiện, không biết vị
    // trí cuộn trang)
    if ('IntersectionObserver' in window && root) {
        const chatboxViewportObserver = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                polling.isInViewport = entry.isIntersecting;
            });

            if (polling.isInViewport) {
                recordActivity();
                // Fetch ngay khi chatbox vừa xuất hiện lại trong viewport, tránh cảm giác lag
                setTimeout(checkNewMessages, 200);
            } else {
                updatePollingInterval();
            }
        }, { threshold: 0 });

        chatboxViewportObserver.observe(root);
    }

    // Input focus events
    if (inputMsg) {
        inputMsg.addEventListener('focus', () => {
            polling.isInputFocused = true;
            stopTitleBlink();
            recordActivity();
        });

        inputMsg.addEventListener('blur', () => {
            polling.isInputFocused = false;
            updatePollingInterval();
        });

        // Input events
        inputMsg.addEventListener('input', () => {
            updateCharCount();
            recordActivity();
        });

        // Prevent sending if over limit
        inputMsg.addEventListener('keypress', (e) => {
            if (inputMsg.value.length >= config.maxMessageLength && e.key !== 'Backspace' && e.key !== 'Delete') {
                e.preventDefault();
                showError(config.i18n.message_too_long || 'Message is too long');
            }
        });

        // Enter to send (with Shift+Enter for new line)
        inputMsg.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (formEl && !state.isSending) {
                    formEl.dispatchEvent(new Event('submit'));
                }
            }
        });
    }

    // Form submit
    if (formEl) {
        formEl.addEventListener('submit', sendMessage);
    }

    // Error close button
    if (errorCloseEl) {
        errorCloseEl.addEventListener('click', hideError);
    }

    // Load more button
    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', fetchOlderMessages);
    }

    // Mouse/scroll activity
    document.addEventListener('mousemove', recordActivityThrottled, { passive: true });
    document.addEventListener('click', recordActivity);

    // Enhanced scroll handling
    if (messagesEl) {
        let loadHistoryTimeout;
        let scrollStabilityTimer;
        
        messagesEl.addEventListener('scroll', function () {
            recordActivity();
            
            if (state.isInitialLoading) {
                return;
            }

            // Clear previous stability timer
            if (scrollStabilityTimer) {
                clearTimeout(scrollStabilityTimer);
            }

            // Wait for scroll to stabilize before making decisions
            scrollStabilityTimer = setTimeout(() => {
                const scrollTop = messagesEl.scrollTop;
                const autoLoadZone = scrollTop < 20;
                const manualButtonZone = scrollTop < 400;
                const canScroll = messagesEl.scrollHeight > messagesEl.clientHeight;

                // Detect scroll direction with larger threshold
                if (Math.abs(scrollTop - state.lastScrollTop) > 8) {
                    if (scrollTop < state.lastScrollTop && !isAtBottom()) {
                        state.userScrolledUp = true;
                        state.lastScrollDirection = 'up';
                    } else if (isAtBottom()) {
                        state.userScrolledUp = false;
                        state.lastScrollDirection = 'down';
                    }
                }

                state.lastScrollTop = scrollTop;

                // Auto-load when very close to top
                if (autoLoadZone && canScroll && state.hasMoreHistory && 
                    !state.isLoadingHistory && state.lastScrollDirection === 'up') {
                    
                    clearTimeout(loadHistoryTimeout);
                    loadHistoryTimeout = setTimeout(() => {
                        fetchOlderMessages();
                    }, 150);
                }
                // Show manual load button
                else if (manualButtonZone && !autoLoadZone && canScroll && 
                         state.hasMoreHistory && !state.isLoadingHistory && 
                         !isAtBottom()) {
                    
                    if (!state.loadMoreButtonVisible) {
                        updateLoadMoreButton(true);
                    }
                }
                // Hide button
                else if (!manualButtonZone || isAtBottom() || !state.hasMoreHistory) {
                    if (state.loadMoreButtonVisible) {
                        updateLoadMoreButton(false);
                    }
                }
            }, 80);
            
        }, { passive: true });
    }

    // ===== GUEST NAME FLOW =====

    if (!config.currentUser && config.allowGuests) {
        // Restore guest name if exists
        if (state.guestName && activeBlock && formNameBlock) {
            if (currentNameBox) currentNameBox.textContent = state.guestName;
            showElement(activeBlock);
            hideElement(formNameBlock);
        }

        // Set guest name
        if (btnSetName) {
            btnSetName.addEventListener('click', function () {
                const name = inputName.value.trim();
                if (!name) {
                    showError(config.i18n.missing_name || 'Display name is required');
                    return;
                }
                
                if (name.length > 50) {
                    showError(config.i18n.name_too_long || 'Name is too long (max 50 characters)');
                    return;
                }
                
                state.guestName = name;
                localStorage.setItem('init_chatbox_guest_name', state.guestName);
                
                if (currentNameBox) currentNameBox.textContent = state.guestName;
                hideElement(formNameBlock);
                showElement(activeBlock);
                
                recordActivity();
                
                // Auto-focus message input after setting name
                setTimeout(() => {
                    if (inputMsg) inputMsg.focus();
                }, 50);
            });
        }

        // Change guest name
        if (btnChangeName) {
            btnChangeName.addEventListener('click', function () {
                state.guestName = '';
                localStorage.removeItem('init_chatbox_guest_name');
                
                showElement(formNameBlock);
                hideElement(activeBlock);
                
                recordActivity();
            });
        }

        // Enter to set name
        if (inputName) {
            inputName.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (btnSetName) btnSetName.click();
                }
            });
        }
    }

    // ===== NOTIFICATION PERMISSION =====

    if (config.enableNotifications && 'Notification' in window && Notification.permission === 'default') {
        const requestPermission = () => {
            Notification.requestPermission();
            document.removeEventListener('click', requestPermission);
        };
        
        document.addEventListener('click', requestPermission, { once: true });
    }

    // ===== SCROLL TO BOTTOM BUTTON =====

    function createScrollButton() {
        const scrollBtn = document.createElement('button');
        scrollBtn.id = 'init-chatbox-scroll-btn';
        scrollBtn.innerHTML = '↓ ' + (config.i18n.new_message || 'New messages');
        scrollBtn.className = 'init-chatbox-scroll-to-bottom';
        hideElement(scrollBtn);
        
        scrollBtn.addEventListener('click', () => {
            scrollToBottom(true);
            hideElement(scrollBtn);
            recordActivity();
        });
        
        if (root) {
            root.style.position = 'relative';
            root.appendChild(scrollBtn);
        }
        
        return scrollBtn;
    }

    const scrollBtn = createScrollButton();

    // Show/hide scroll button
    if (messagesEl) {
        messagesEl.addEventListener('scroll', function () {
            if (state.isInitialLoading) return;
            
            if (state.userScrolledUp && !isAtBottom()) {
                showElement(scrollBtn);
            } else {
                hideElement(scrollBtn);
            }
        }, { passive: true });
    }

    // ===== INITIALIZATION =====

    function initializeChat() {
        // Load initial messages
        if (loadingEl) showElement(loadingEl);
        
        const url = withRoom(withQuery(config.fetchUrl, 'limit=15'));
        const { promise } = createManagedRequest(url, seenRequestOptions(), 'init');
        
        promise
            .then(response => isSeenNonceFailure(response).then(failed => {
                if (failed) {
                    disableSeenAuth();
                    setTimeout(initializeChat, 0);
                    return null;
                }
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                return response.json();
            }))
            .then(data => {
                if (!data) return;
                handlePinnedFromResponse(data);
                if (window._initChatPinHandleResponse) window._initChatPinHandleResponse(data);
                if (messagesListEl) messagesListEl.innerHTML = '';
                adoptSignal(data, '');
                
                if (data.success && data.messages && data.messages.length > 0) {
                    // API returns latest messages in DESC order
                    // Reverse to show oldest->newest
                    const messagesInOrder = [...data.messages].reverse();
                    messagesInOrder.forEach(msg => {
                        // Cache messages during initialization
                        state.messageCache.set(msg.id, msg);
                        appendMessage(msg, false);
                    });
                    
                    // Ensure proper scroll to bottom
                    const scrollToBottomInit = () => {
                        if (messagesEl) {
                            messagesEl.scrollTop = messagesEl.scrollHeight;
                        }
                    };
                    
                    scrollToBottomInit();
                    setTimeout(scrollToBottomInit, 10);
                    setTimeout(scrollToBottomInit, 50);
                    
                    setTimeout(() => {
                        scrollToBottomInit();
                        state.isInitialLoading = false;
                        if (loadingEl) hideElement(loadingEl);
                        applySeen(data.seen);
                        updateSeenPosition();
                    }, 100);
                    
                    if (!data.has_more) {
                        state.hasMoreHistory = false;
                    }
                } else {
                    // No messages - show empty state
                    if (messagesListEl) {
                        const emptyDiv = document.createElement('div');
                        emptyDiv.className = 'init-chatbox-empty';
                        emptyDiv.textContent = config.i18n.empty_message || 'No messages yet. Be the first to chat!';
                        messagesListEl.appendChild(emptyDiv);
                    }
                    
                    state.isInitialLoading = false;
                    if (loadingEl) hideElement(loadingEl);
                }
            })
            .catch(error => {
                console.error('Initial load error:', error);
                
                if (messagesListEl) {
                    const errorDiv = document.createElement('div');
                    errorDiv.className = 'init-chatbox-empty';
                    errorDiv.textContent = config.i18n.network_error || 'Failed to load messages';
                    messagesListEl.appendChild(errorDiv);
                }
                
                state.isInitialLoading = false;
                if (loadingEl) hideElement(loadingEl);
                
                showError(config.i18n.network_error || 'Failed to load messages');
            });
    }

    // ===== SEEN RECEIPTS (1.4.1) =====
    // Giống Messenger: mỗi người chỉ xuất hiện 1 lần, dưới tin mới nhất họ ĐÃ THẬT SỰ xem
    // (tab đang mở, khung chat trong màn hình, đang ở cuối khung chat). Vị trí đọc gửi kèm
    // request poll (seen_id); server chỉ trả danh sách khi nó đổi (seen_v).

    function seenQuery() {
        if (!seenState.enabled || !seenState.authPoll) return '';
        return `&seen_id=${seenState.seenId}&seen_v=${encodeURIComponent(seenState.v)}&seen_t=${seenState.t}`;
    }

    function seenRequestOptions() {
        if (!seenState.enabled || !seenState.authPoll) return {};
        return { headers: { 'X-WP-Nonce': InitChatEngineData.nonce }, credentials: 'same-origin' };
    }

    function isSeenNonceFailure(response) {
        if (!seenState.authPoll || response.status !== 403) return Promise.resolve(false);
        return response.clone().json()
            .then(body => !!(body && body.code === 'rest_cookie_invalid_nonce'))
            .catch(() => false);
    }

    function disableSeenAuth() {
        seenState.authPoll = false;
        seenState.readers = [];
        scheduleRenderSeen();
    }

    function updateSeenPosition() {
        if (!seenState.enabled || !seenState.authPoll || !state.lastMessageId) return;
        if (document.hidden || !polling.isInViewport || state.isInitialLoading) return;
        if (!isAtBottom()) return;
        seenState.seenId = Math.max(seenState.seenId, state.lastMessageId);
    }

    function applySeen(seen) {
        if (!seenState.enabled || !seen || !Array.isArray(seen.r)) return;

        const profiles = seen.u || {};
        Object.keys(profiles).forEach(uid => {
            seenState.profiles.set(parseInt(uid, 10), profiles[uid]);
        });

        seenState.v = String(seen.v || '');
        seenState.t = parseInt(seen.t, 10) || 0;
        seenState.readers = seen.r.map(r => [parseInt(r[0], 10), parseInt(r[1], 10)]);

        // Thiếu hồ sơ của ai đó (vd: đã bỏ lỡ 1 lần cập nhật) -> lần poll sau xin lại đủ.
        if (seenState.readers.some(r => !seenState.profiles.has(r[0]))) {
            seenState.t = 0;
            seenState.v = '';
        }

        scheduleRenderSeen();
    }

    function scheduleRenderSeen() {
        if (!seenState.enabled || seenState.renderQueued) return;
        seenState.renderQueued = true;
        requestAnimationFrame(() => {
            seenState.renderQueued = false;
            renderSeen();
        });
    }

    function seenTitle(names) {
        const shown = names.slice(0, 20).join(', ');
        const others = names.length - 20;
        const list = others > 0
            ? (config.i18n.seen_and_others || '%1$s and %2$s others').replace('%1$s', shown).replace('%2$s', String(others))
            : shown;
        return (config.i18n.seen_by || 'Seen by %s').replace('%s', list);
    }

    function renderSeen() {
        if (!messagesListEl) return;

        const msgEls = Array.from(messagesListEl.querySelectorAll('.init-chatbox-message[data-message-id]'));
        const ids = msgEls.map(el => parseInt(el.dataset.messageId, 10));
        const me = parseInt(InitChatEngineData.current_user_id, 10) || 0;
        const groups = new Map(); // index tin -> [user_id...]

        if (seenState.authPoll && ids.length) {
            seenState.readers.forEach(([uid, mid]) => {
                if (!uid || uid === me || !seenState.profiles.has(uid)) return;

                // Tin lớn nhất <= mid (tin đúng vị trí có thể đã bị xóa).
                let lo = 0, hi = ids.length - 1, idx = -1;
                while (lo <= hi) {
                    const m = (lo + hi) >> 1;
                    if (ids[m] <= mid) { idx = m; lo = m + 1; } else { hi = m - 1; }
                }
                if (idx < 0) return; // tin họ đã xem chưa được tải (cũ hơn)

                // Không hiện người đọc dưới tin của chính họ (họ hiển nhiên đã xem).
                if (parseInt(msgEls[idx].dataset.userId || '0', 10) === uid) return;

                if (!groups.has(idx)) groups.set(idx, []);
                groups.get(idx).push(uid);
            });
        }

        const signature = Array.from(groups.entries()).map(([i, u]) => ids[i] + ':' + u.join(',')).join('|');
        if (signature === seenState.signature) return;
        seenState.signature = signature;

        const wasAtBottom = isAtBottom();
        messagesListEl.querySelectorAll('.init-chatbox-seen').forEach(el => el.remove());

        const max = Math.max(1, parseInt(config.seen.max_avatars, 10) || 5);

        groups.forEach((uids, idx) => {
            const names = uids.map(uid => (seenState.profiles.get(uid) || [''])[0]).filter(Boolean);
            const label = seenTitle(names);

            const box = document.createElement('div');
            box.className = 'init-chatbox-seen';

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'init-chatbox-seen-list';
            btn.setAttribute('title', label);
            btn.setAttribute('aria-label', label);

            uids.slice(0, max).forEach(uid => {
                const profile = seenState.profiles.get(uid) || ['', ''];
                if (profile[1]) {
                    const img = document.createElement('img');
                    img.className = 'init-chatbox-seen-avatar';
                    img.src = profile[1];
                    img.alt = '';
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    btn.appendChild(img);
                } else {
                    const span = document.createElement('span');
                    span.className = 'init-chatbox-seen-avatar init-chatbox-seen-letter';
                    span.textContent = (profile[0] || '?').charAt(0).toUpperCase();
                    btn.appendChild(span);
                }
            });

            if (uids.length > max) {
                const more = document.createElement('span');
                more.className = 'init-chatbox-seen-more';
                more.textContent = '+' + (uids.length - max);
                btn.appendChild(more);
            }

            box.appendChild(btn);
            msgEls[idx].appendChild(box);

            // Hook cho theme (vd: đổi title thành tooltip riêng).
            if (typeof window.initChatEngineSeenHook === 'function') {
                window.initChatEngineSeenHook(box, uids.map(uid => ({
                    id: uid,
                    name: (seenState.profiles.get(uid) || [''])[0],
                    avatar: (seenState.profiles.get(uid) || ['', ''])[1]
                })), label);
            }
        });

        if (wasAtBottom && messagesEl) {
            messagesEl.scrollTop = messagesEl.scrollHeight;
        }
    }

    if (seenState.enabled) {
        if (messagesEl) {
            let seenScrollQueued = false;
            messagesEl.addEventListener('scroll', () => {
                if (seenScrollQueued) return;
                seenScrollQueued = true;
                requestAnimationFrame(() => {
                    seenScrollQueued = false;
                    updateSeenPosition();
                });
            }, { passive: true });
        }
        document.addEventListener('visibilitychange', updateSeenPosition);
    }

    // ===== START EVERYTHING =====

    // Initialize network status
    handleOnlineStatus();

    // Initialize character count
    updateCharCount();

    // Initialize chat
    initializeChat();

    // Start polling for new messages
    startPolling();

    // ===== CLEANUP =====

    // 1.4.4: dùng pagehide thay cho beforeunload. beforeunload cũng chạy khi bấm link mailto: hay
    // tải file (trang vẫn ở đó) -> trước đây bộ hẹn giờ bị xóa và chat đứng luôn. Quay lại trang bằng
    // nút Back (bfcache) thì chạy lại và lấy tin ngay.
    window.addEventListener('pageshow', (event) => {
        if (!event.persisted) return;
        signal.busy = false;
        recordActivity();
        startPolling();
        setTimeout(fetchNow, 100);
    });

    window.addEventListener('pagehide', () => {
        // Clear all timers
        if (polling.timer) {
            clearInterval(polling.timer);
            polling.timer = null;
        }
        if (state.scrollStabilityTimer) {
            clearTimeout(state.scrollStabilityTimer);
        }
        if (titleNotification.blinkTimer) {
            clearInterval(titleNotification.blinkTimer);
        }
        
        // Abort all pending requests
        for (const [id, request] of state.pendingRequests) {
            if (request.controller) {
                request.controller.abort();
            }
        }
        state.pendingRequests.clear();
    });

    // Performance monitoring (optional)
    if (window.performance && window.performance.mark) {
        window.performance.mark('chat-script-loaded');
    }

    // ============================================================
    // PINNED MESSAGE FEATURE
    // ============================================================

    // ---- Helpers i18n ------------------------------------------

    /**
     * Lấy chuỗi i18n từ config, fallback sang giá trị mặc định
     * để tránh hiển thị undefined nếu key bị thiếu.
     */
    function pinT( key, fallback ) {
        return ( config.i18n && config.i18n[ key ] ) ? config.i18n[ key ] : ( fallback || key );
    }

    // ---- Config ------------------------------------------------

    // Tính base namespace URL từ fetchUrl đã có trong config
    // config.fetchUrl = .../namespace/messages  → cắt /messages
    const PIN_NAMESPACE_URL = config.fetchUrl
        ? config.fetchUrl.replace( /\/messages\/?(\?.*)?$/, '' )
        : '';

    const isAdmin = !! InitChatEngineData.is_admin;

    // ---- State -------------------------------------------------

    let pinnedState = {
        currentPinnedId : null,
        data            : null,
        isPinning       : false,
    };

    // ---- DOM: Banner -------------------------------------------

    const pinnedBanner = ( function createPinnedBanner() {
        const el = document.createElement( 'div' );
        el.id        = 'init-chatbox-pinned-banner';
        el.className = 'init-chatbox-pinned-banner';
        el.setAttribute( 'aria-label', pinT( 'pinned_label', 'Pinned message' ) );
        el.setAttribute( 'role', 'region' );
        el.style.display = 'none';

        el.innerHTML = `
            <div class="init-chatbox-pinned-inner">
                <span class="init-chatbox-pinned-icon" aria-hidden="true">📌</span>
                <div class="init-chatbox-pinned-clickable" role="button" tabindex="0">
                    <span class="init-chatbox-pinned-label"></span>
                    <span class="init-chatbox-pinned-text"></span>
                </div>
            <button type="button" class="init-chatbox-pinned-expand" aria-label="Expand">
                ⤢
            </button>
                <button
                    type="button"
                    class="init-chatbox-pinned-unpin ${isAdmin ? '' : 'ice-hidden'}"
                ></button>
            </div>
        `;

        // Gắn text & aria sau khi i18n sẵn sàng
        const labelEl   = el.querySelector( '.init-chatbox-pinned-label' );
        const unpinBtn  = el.querySelector( '.init-chatbox-pinned-unpin' );

        if ( labelEl ) {
            labelEl.textContent = pinT( 'pinned_label', 'Pinned message' );
        }
        if ( unpinBtn ) {
            unpinBtn.textContent = pinT( 'pinned_unpin', 'Unpin' );
            unpinBtn.title       = pinT( 'unpin_this_message', 'Unpin this message' );
            unpinBtn.setAttribute( 'aria-label', pinT( 'unpin_this_message', 'Unpin this message' ) );
        }

        // Gắn vào DOM: ngay trước khung tin nhắn
        if ( messagesEl && messagesEl.parentNode ) {
            messagesEl.parentNode.insertBefore( el, messagesEl );
        } else if ( root ) {
            root.insertBefore( el, root.firstChild );
        }

        return el;


    } )();

    // ---- Render Banner -----------------------------------------

    function renderPinnedBanner( pinData ) {
        if ( ! pinnedBanner ) return;

        if ( ! pinData || ! pinData.id ) {
            pinnedBanner.style.display = 'none';
            pinnedBanner.classList.remove('expanded');
            pinnedState.currentPinnedId = null;
            pinnedState.data = null;

            messagesListEl && messagesListEl
                .querySelectorAll( '.pinned-highlight' )
                .forEach( function ( el ) { el.classList.remove( 'pinned-highlight' ); } );

            updateAllPinButtons( null );
            return;
        }

        pinnedState.currentPinnedId = pinData.id;
        pinnedState.data = pinData;

        const rawText = ( pinData.message || '' )
            .replace( /<[^>]+>/g, '' )
            .replace( /\s+/g, ' ' )
            .trim();
        const preview = rawText.length > 100
            ? rawText.substring( 0, 100 ) + '\u2026'
            : rawText;

        const textEl = pinnedBanner.querySelector( '.init-chatbox-pinned-text' );
        if ( textEl ) {
            textEl.textContent = preview;
            textEl.dataset.full = rawText;
        }

        pinnedBanner.style.display = '';
        updateAllPinButtons( pinData.id );
    }

    // ---- Pin button per message --------------------------------

    function addPinButtonToMessage( msgEl, messageId ) {
        if ( ! isAdmin || ! msgEl ) return;
        if ( msgEl.querySelector( '.init-chatbox-pin-btn' ) ) return;

        const isCurrentlyPinned = pinnedState.currentPinnedId !== null
            && String( pinnedState.currentPinnedId ) === String( messageId );

        const btn = document.createElement( 'button' );
        btn.type      = 'button';
        btn.className = 'init-chatbox-pin-btn' + ( isCurrentlyPinned ? ' pinned-active' : '' );
        btn.dataset.msgId = messageId;
        btn.textContent = pinT( isCurrentlyPinned ? 'unpin_action' : 'pin_action', isCurrentlyPinned ? 'Unpin' : 'Pin' );
        btn.title       = pinT( isCurrentlyPinned ? 'unpin_this_message' : 'pin_this_message', isCurrentlyPinned ? 'Unpin this message' : 'Pin this message' );
        btn.setAttribute( 'aria-label', btn.title );

        btn.addEventListener( 'click', function ( e ) {
            e.stopPropagation();
            const alreadyPinned = pinnedState.currentPinnedId !== null
                && String( pinnedState.currentPinnedId ) === String( this.dataset.msgId );
            if ( alreadyPinned ) {
                doUnpin();
            } else {
                doPin( parseInt( this.dataset.msgId, 10 ) );
            }
        } );

        msgEl.appendChild( btn );
    }

    function updateAllPinButtons( pinnedId ) {
        if ( ! messagesListEl ) return;

        messagesListEl.querySelectorAll( '.init-chatbox-pin-btn' ).forEach( function ( btn ) {
            const isThisPinned = pinnedId !== null && String( pinnedId ) === String( btn.dataset.msgId );
            btn.textContent    = pinT( isThisPinned ? 'unpin_action' : 'pin_action', isThisPinned ? 'Unpin' : 'Pin' );
            btn.title          = pinT( isThisPinned ? 'unpin_this_message' : 'pin_this_message', isThisPinned ? 'Unpin this message' : 'Pin this message' );
            btn.setAttribute( 'aria-label', btn.title );
            btn.classList.toggle( 'pinned-active', !! isThisPinned );
        } );
    }

    // ---- API calls --------------------------------------------

    function doPin( messageId ) {
        if ( pinnedState.isPinning ) return;
        pinnedState.isPinning = true;

        messagesListEl && messagesListEl
            .querySelectorAll( '.init-chatbox-pin-btn' )
            .forEach( function ( b ) { b.disabled = true; } );

        fetch( PIN_NAMESPACE_URL + '/pin', {
            method  : 'POST',
            headers : {
                'Content-Type' : 'application/json',
                'X-WP-Nonce'   : InitChatEngineData.nonce,
            },
            body: JSON.stringify( { message_id: messageId, room: config.room, room_token: config.roomToken } ),
        } )
        .then( function ( r ) {
            if ( ! r.ok ) throw new Error( 'HTTP ' + r.status );
            return r.json();
        } )
        .then( function ( data ) {
            if ( data.success ) {
                renderPinnedBanner( data.pinned_message );
            } else {
                showError( data.message || pinT( 'pin_failed', 'Could not pin message.' ) );
            }
        } )
        .catch( function () {
            showError( pinT( 'pin_connect_error', 'Connection error while pinning.' ) );
        } )
        .finally( function () {
            pinnedState.isPinning = false;
            messagesListEl && messagesListEl
                .querySelectorAll( '.init-chatbox-pin-btn' )
                .forEach( function ( b ) { b.disabled = false; } );
        } );
    }

    function doUnpin() {
        if ( pinnedState.isPinning ) return;
        pinnedState.isPinning = true;

        const unpinBtn = pinnedBanner.querySelector( '.init-chatbox-pinned-unpin' );
        if ( unpinBtn ) unpinBtn.disabled = true;

        fetch( withRoom( PIN_NAMESPACE_URL + '/pin' ), {
            method  : 'DELETE',
            headers : { 'X-WP-Nonce': InitChatEngineData.nonce },
        } )
        .then( function ( r ) {
            if ( ! r.ok ) throw new Error( 'HTTP ' + r.status );
            return r.json();
        } )
        .then( function ( data ) {
            if ( data.success ) {
                renderPinnedBanner( null );
            } else {
                showError( data.message || pinT( 'unpin_failed', 'Could not unpin message.' ) );
            }
        } )
        .catch( function () {
            showError( pinT( 'unpin_connect_error', 'Connection error while unpinning.' ) );
        } )
        .finally( function () {
            pinnedState.isPinning = false;
            if ( unpinBtn ) unpinBtn.disabled = false;
        } );
    }

    // ---- Banner buttons ----------------------------------------

    // Click vào vùng nội dung banner → jump đến tin nhắn
    const pinnedClickable = pinnedBanner.querySelector( '.init-chatbox-pinned-clickable' );
    if ( pinnedClickable ) {
        const jumpToPinned = function () {
            if ( ! pinnedState.currentPinnedId || ! messagesListEl ) return;

            const target = messagesListEl.querySelector(
                '[data-message-id="' + pinnedState.currentPinnedId + '"]'
            );

            if ( target ) {
                target.scrollIntoView( { behavior: 'smooth', block: 'center' } );
                target.classList.remove( 'pinned-highlight' );
                requestAnimationFrame( function () {
                    target.classList.add( 'pinned-highlight' );
                    setTimeout( function () {
                        target.classList.remove( 'pinned-highlight' );
                    }, 1800 );
                } );
            } else {
                showError( pinT( 'pin_not_loaded', 'Pinned message is not loaded yet. Scroll up to load history.' ), true );
            }
        };

        pinnedClickable.addEventListener( 'click', jumpToPinned );

        // Keyboard: Enter / Space
        pinnedClickable.addEventListener( 'keydown', function ( e ) {
            if ( e.key === 'Enter' || e.key === ' ' ) {
                e.preventDefault();
                jumpToPinned();
            }
        } );
    }

    const unpinBannerBtn = pinnedBanner.querySelector( '.init-chatbox-pinned-unpin' );
    if ( unpinBannerBtn && isAdmin ) {
        unpinBannerBtn.addEventListener( 'click', doUnpin );
    }

    const expandBtn = pinnedBanner.querySelector('.init-chatbox-pinned-expand');

    if (expandBtn) {
        let expanded = false;

        expandBtn.addEventListener('click', function (e) {
            e.stopPropagation();

            const textEl = pinnedBanner.querySelector('.init-chatbox-pinned-text');
            if (!textEl) return;

            const full = textEl.dataset.full || textEl.textContent;

            if (!expanded) {
                textEl.textContent = full;
                textEl.classList.add('expanded');
                expandBtn.textContent = '⤡';
                expanded = true;
            } else {
                const preview = full.length > 100
                    ? full.substring(0, 100) + '\u2026'
                    : full;

                textEl.textContent = preview;
                textEl.classList.remove('expanded');
                expandBtn.textContent = '⤢';
                expanded = false;
            }
        });
    }

    // ---- MutationObserver: thêm pin button vào message mới ----

    if ( isAdmin && messagesListEl ) {
        const pinObserver = new MutationObserver( function ( mutations ) {
            mutations.forEach( function ( mutation ) {
                mutation.addedNodes.forEach( function ( node ) {
                    if ( node.nodeType !== Node.ELEMENT_NODE ) return;

                    if ( node.classList && node.classList.contains( 'init-chatbox-message' ) ) {
                        addPinButtonToMessage( node, node.dataset.messageId );
                        return;
                    }

                    if ( node.querySelectorAll ) {
                        node.querySelectorAll( '.init-chatbox-message[data-message-id]' )
                            .forEach( function ( el ) {
                                addPinButtonToMessage( el, el.dataset.messageId );
                            } );
                    }
                } );
            } );
        } );

        pinObserver.observe( messagesListEl, { childList: true, subtree: false } );
    }

    // ---- handlePinnedFromResponse ------------------------------

    function handlePinnedFromResponse( data ) {
        if ( ! data || ! data.success ) return;

        if ( Object.prototype.hasOwnProperty.call( data, 'pinned_message' ) ) {
            const incoming   = data.pinned_message;
            const incomingId = incoming ? incoming.id : null;

            // Chỉ re-render khi ID thay đổi (tránh flicker khi polling)
            if ( incomingId !== pinnedState.currentPinnedId ) {
                renderPinnedBanner( incoming || null );
            }
        }
    }

    window._initChatPinHandleResponse = handlePinnedFromResponse;

    // ---- Load trạng thái pin ban đầu --------------------------
    // Không cần request riêng (?limit=1) như trước: response của lần tải tin nhắn
    // đầu tiên (initializeChat) đã kèm sẵn pinned_message và được xử lý qua
    // handlePinnedFromResponse() - tiết kiệm 1 request REST cho mỗi lượt tải trang.

    // ============================================================
    // END PINNED MESSAGE FEATURE
    // ============================================================
});
