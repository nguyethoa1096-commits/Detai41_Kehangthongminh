/* Shared pure application logic. Used by Node-RED and node:test, no network calls. */
'use strict';
function shelfEngine(state, msg, config, now) {
    const C = config;
    now = now === undefined ? Date.now() : now;
    const fresh = () => ({latest:null, history:[], events:[], low:false, seen:[], pending:null,
        capacity:C.capacity_qty, capacityWeight:C.capacity_weight_kg||null, availability:'unknown', anomaly:false,
        mqtt:'unknown', rejected:0, historySource:'session', lastSeen:null});
    state = state || {live:fresh(), demo:fresh(), mode:'live', seq:0};
    const viewedMode = state.mode;
    let commands = [], logs = [], queries = [], notices = [];
    let s = state[state.mode];
    const finite = x => typeof x === 'number' && Number.isFinite(x);
    const qtyOk = x => Number.isInteger(x) && x >= 0 && x <= 100000;
    function event(kind, detail, timestamp=now) {
        const e = {timestamp, mode:s===state.live?'live':'demo', device_id:C.device_id, kind, detail:String(detail)};
        s.events.push(e);
        s.events = s.events.slice(-C.max_events);
        logs.push({type:'event', ...e});
    }
    function reject(detail) { s.rejected++; notices.push(detail); event('REJECTED', detail); }
    function decode(raw) {
        if (typeof raw === 'string') return JSON.parse(raw);
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)) return JSON.parse(raw.toString());
        return raw;
    }
    function normalize(d, timestamp, historical) {
        if (!d || d.device_id !== C.device_id || !finite(d.weight_kg) || d.weight_kg < 0 ||
            !qtyOk(d.stock_qty) || !finite(timestamp) || timestamp > now + 60000) return null;
        const cap = qtyOk(d.capacity_qty) && d.capacity_qty > 0 ? d.capacity_qty : s.capacity;
        const capWeight=finite(d.capacity_weight_kg) && d.capacity_weight_kg>0?d.capacity_weight_kg:
            qtyOk(d.capacity_qty) && d.capacity_qty>0?d.capacity_qty*C.weight_per_item_kg:
            s.capacityWeight || (cap?cap*C.weight_per_item_kg:null);
        const inferred = Math.round(d.weight_kg / C.weight_per_item_kg);
        const valid = d.sensor_ok !== false && inferred === d.stock_qty;
        return {timestamp, received_at:now, device_id:d.device_id, weight_kg:d.weight_kg,
            stock_qty:d.stock_qty, capacity_qty:cap || (capWeight?Math.round(capWeight/C.weight_per_item_kg):null),
            capacity_weight_kg:capWeight, stock_percent:capWeight?Math.round(d.weight_kg/capWeight*100000000)/1000000:null,
            temperature:finite(d.temperature)?d.temperature:null,
            humidity:finite(d.humidity) && d.humidity>=0 && d.humidity<=100?d.humidity:null,
            sensor_ok:valid, issue:d.sensor_ok===false?'Cảm biến cân báo lỗi':
                inferred!==d.stock_qty?'Số lượng không khớp khối lượng/đơn vị đã cấu hình':'',
            led_state:asBool(d.led_state ?? d.led_status),
            buzzer_state:asBool(d.buzzer_state ?? d.buzzer_status),
            control_mode:['AUTO','MANUAL'].includes(d.control_mode)?d.control_mode:null,
            uptime_s:finite(d.uptime_s ?? d.uptime)?(d.uptime_s ?? d.uptime):null,
            rssi:finite(d.rssi ?? d.RSSI)?(d.rssi ?? d.RSSI):null,
            packet_id:d.packet_id, boot_id:d.boot_id, historical:!!historical};
    }
    function asBool(v){return v===true||v===1?true:v===false||v===0?false:null;}
    try {
        if (msg.topic === 'ui/mode') {
            if (!['live','demo'].includes(msg.payload)) throw Error('Chế độ không hợp lệ');
            state.mode = msg.payload; s = state[state.mode];
            event('MODE', state.mode==='demo'?'Chế độ thử; không phát lệnh MQTT':'Chế độ trực tiếp');
        } else if (msg.topic === 'ui/capacity') {
            const cap = Number(msg.payload);
            if (!qtyOk(cap) || cap < 1) throw Error('Sức chứa phải là số nguyên từ 1 đến 100000');
            s.capacity = cap;
            s.capacityWeight=cap*C.weight_per_item_kg;
            if (s.latest) s.latest.stock_percent = s.latest.weight_kg/s.capacityWeight*100;
            if (s.latest) s.latest.capacity_qty = cap;
            if (s.latest) s.latest.capacity_weight_kg=s.capacityWeight;
            event('CAPACITY', 'Sức chứa tham chiếu '+cap+' sản phẩm; áp dụng rule từ mẫu mới tiếp theo');
        } else if(msg.topic==='ui/capacity-weight'){
            const weight=Number(msg.payload);
            if(!finite(weight)||weight<=0||weight>100000)throw Error('Sức chứa kg phải lớn hơn0');
            s.capacityWeight=weight;s.capacity=Math.round(weight/C.weight_per_item_kg);
            if(s.latest){s.latest.capacity_weight_kg=weight;s.latest.capacity_qty=s.capacity;s.latest.stock_percent=s.latest.weight_kg/weight*100;}
            event('CAPACITY','Sức chứa tham chiếu '+weight+'kg; % tính theo khối lượng');
        } else if (msg.topic === 'mqtt/status') {
            const text = String(msg.status?.text || msg.payload || '').toLowerCase();
            state.live.mqtt = /disconnected|not connected|lost|error|closed/.test(text)?'off':/connected/.test(text)?'on':'unknown';
        } else if (msg.topic === 'ui/history/session') {
            s.historySource='session';s.query=null;
        } else if (msg.topic === 'ui/history') {
            if (state.mode !== 'live') throw Error('Chỉ truy vấn database ở chế độ trực tiếp');
            const from = Number(msg.payload?.from), to = Number(msg.payload?.to);
            if (!finite(from) || !finite(to) || from>to) throw Error('Khoảng thời gian không hợp lệ');
            const request_id = 'history-'+now+'-'+(++state.seq);
            s.query = {request_id, from, to, sent_at:now};
            queries.push({topic:'sv3/history/request', payload:{request_id, device_id:C.device_id, from, to,
                limit:C.max_samples}});
            event('HISTORY_REQUEST','Đã yêu cầu SV2; chưa xác nhận có dữ liệu database');
        } else if(msg.topic===C.base_topic+'/status' || msg.topic===C.base_topic+'/events' || msg.topic==='sv3/events'){
            let d;try{d=decode(msg.payload);}catch{d=String(msg.payload);}s=state.live;
            const kind=typeof d==='string'?d.toUpperCase():String(d?.kind||d?.event||d?.status||'').toUpperCase();
            if(d?.device_id && d.device_id!==C.device_id)throw Error('Sự kiện sai thiết bị');
            if(d?.timestamp!==undefined && (!finite(d.timestamp)||d.timestamp<0||d.timestamp>now+60000))throw Error('Timestamp sự kiện không hợp lệ');
            if(['OFFLINE','SYSTEM_OFFLINE'].includes(kind))s.availability='off';
            if(['ONLINE','SYSTEM_ONLINE'].includes(kind))s.availability='on';
            if(['ANOMALY','THEFT','WEIGHT_DROP'].includes(kind))s.anomaly=true;
            if(kind==='ANOMALY_CLEARED')s.anomaly=false;
            if(!kind || kind.length>80)throw Error('Sự kiện thiếu loại hợp lệ');
            if(msg.retain!==true)event(kind,(d?.detail||kind)+(d?.actor?' / '+d.actor:'')+(d?.source?' / '+d.source:''),d?.timestamp??now);
            s=state[state.mode];
        } else if(msg.topic==='sv3/history/error'){
            const d=decode(msg.payload);s=state.live;
            if(!s.query || d?.request_id!==s.query.request_id)throw Error('Lỗi database không khớp yêu cầu');
            s.query=null;event('HISTORY_ERROR',d.error||'Không đọc được database');notices.push(d.error||'Không đọc được database');s=state[state.mode];
        } else if (msg.topic === 'sv3/history/response') {
            const d = decode(msg.payload);
            s = state.live;
            if (!d || !s.query || d.request_id !== s.query.request_id) throw Error('Phản hồi database không khớp request_id');
            if (!Array.isArray(d.samples) || !Array.isArray(d.events) || d.samples.length>C.max_samples || d.events.length>C.max_events)
                throw Error('Database phải trả samples/events trong giới hạn quy định');
            const rows = d.samples.map(r => normalize(r, r.timestamp, true));
            if (rows.some(r=>!r || r.timestamp<s.query.from || r.timestamp>s.query.to))
                throw Error('Database có mẫu không hợp lệ/ngoài khoảng truy vấn');
            const events = d.events.map(e=>({timestamp:e.timestamp,device_id:C.device_id,mode:'live',kind:String(e.kind),detail:String(e.detail)}));
            if (events.some(e=>!finite(e.timestamp)||e.timestamp<s.query.from||e.timestamp>s.query.to))
                throw Error('Database có sự kiện ngoài khoảng truy vấn');
            s.dbHistory = rows.sort((a,b)=>a.timestamp-b.timestamp);
            s.dbEvents = events.sort((a,b)=>a.timestamp-b.timestamp);
            s.historySource = 'database'; s.query = null;
            if(d.truncated)notices.push('Database vượt giới hạn; chọn khoảng ngắn hơn để xem/xuất đủ dữ liệu');
            // Never replace live/latest from historical database data.
            notices.push('Đã nhận lịch sử database; trạng thái trực tiếp được giữ nguyên');
            s = state[state.mode];
        } else if (msg.topic === 'ui/command') {
            const action = String(msg.payload);
            if (!(C.enabled_commands||['OFF_BUZZER','ON_BUZZER','RESET_ALERT']).includes(action)) throw Error('Lệnh không được hỗ trợ');
            if (!s.latest || !s.latest.sensor_ok || now-s.lastSeen>C.stale_ms) throw Error('Thiết bị chưa có dữ liệu hợp lệ hoặc đã quá hạn');
            if (s.pending?.status==='pending') throw Error('Đang chờ kết quả lệnh trước');
            const id = 'sv3-'+now+'-'+(++state.seq);
            s.pending = {command_id:id, action, sent_at:now, status:'pending'};
            event('COMMAND_SENT', action+' / '+id);
            if (state.mode==='demo') {
                s.pending.status = 'demo';
                event('COMMAND_DEMO', 'Chỉ thử giao diện; không tác động ESP32');
            } else commands.push({topic:C.base_topic+'/command', payload:C.command_format==='json'?
                JSON.stringify({device_id:C.device_id,command_id:id,command:action}):action, qos:'1', retain:false});
        } else if (msg.topic === C.base_topic+'/ack') {
            const d = decode(msg.payload); s = state.live;
            if (!d || d.device_id!==C.device_id || !s.pending || s.pending.status!=='pending' || d.command_id!==s.pending.command_id)
                throw Error('ACK không khớp thiết bị/lệnh đang chờ');
            if (!['applied','rejected'].includes(d.status)) throw Error('ACK phải là applied hoặc rejected');
            s.pending.status = d.status;
            event('COMMAND_ACK',s.pending.action+': '+d.status);
            s = state[state.mode];
        } else if (msg.topic === C.base_topic+'/telemetry' || msg.topic === 'demo/telemetry') {
            const isDemo = msg.topic==='demo/telemetry';
            // Incoming live packets still update live state while viewing demo.
            const viewed = state.mode;
            state.mode = isDemo?'demo':'live'; s = state[state.mode];
            const d = decode(msg.payload);
            const historical = d?.synced===true;
            if (historical && !finite(d.measured_at_ms)) throw Error('Gói sync thiếu measured_at_ms (epoch milliseconds)');
            const ts = historical?d.measured_at_ms:now;
            const row = normalize(d, ts, historical);
            if (!row) throw Error('Telemetry sai thiết bị, khối lượng, số lượng hoặc thời gian');
            if (Number.isInteger(d.packet_id) && d.packet_id>=0 && typeof d.boot_id==='string') {
                const key = d.boot_id+':'+d.packet_id;
                if (s.seen.includes(key)) {state.mode=viewed; s=state[viewed]; return finish();}
                s.seen.push(key); s.seen=s.seen.slice(-C.max_samples);
            }
            s.history.push(row); s.history.sort((a,b)=>a.timestamp-b.timestamp); s.history=s.history.slice(-C.max_samples);
            logs.push({type:'sample',mode:state.mode,...row});
            if (!historical) {
                const prev = s.latest;
                s.latest = row; s.lastSeen = now;s.availability='on';
                if(d.anomaly===true || d.is_anomaly===true){if(!s.anomaly)event('ANOMALY','Thiết bị báo giảm khối lượng bất thường');s.anomaly=true;}
                if(d.anomaly===false || d.is_anomaly===false){if(s.anomaly)event('ANOMALY_CLEARED','Thiết bị xác nhận hết bất thường');s.anomaly=false;}
                if (!row.sensor_ok) {if (prev?.sensor_ok!==false) event('SENSOR_FAULT',row.issue);}
                else {
                    if (prev?.sensor_ok===false) event('SENSOR_RECOVERED','Cảm biến cân đã có dữ liệu hợp lệ');
                    const wasLow = s.low;
                    if(row.stock_percent!==null){
                        if (row.stock_percent<C.low_percent) s.low=true;
                        else if (row.stock_percent>=C.recovery_percent) s.low=false;
                    }
                    if (!prev || wasLow!==s.low || (prev.stock_qty===0)!==(row.stock_qty===0)) {
                        if (row.stock_qty===0) event('EMPTY','Kệ hết hàng — 0%');
                        else if (s.low) event('LOW','Tồn '+row.stock_percent.toFixed(1)+'% (<15% hoặc đang giữ cảnh báo)');
                        else if (wasLow) event('RECOVERED','Đã bổ sung hàng: '+row.stock_percent.toFixed(1)+'%');
                    }
                }
                if (s.pending?.status==='pending' && now>s.pending.sent_at &&
                    ((s.pending.action==='OFF_BUZZER' && row.buzzer_state===false) ||
                    (s.pending.action==='ON_BUZZER' && row.buzzer_state===true) ||
                    (s.pending.action==='ON_LED' && row.led_state===true) ||
                    (s.pending.action==='OFF_LED' && row.led_state===false) ||
                    (s.pending.action==='SET_AUTO' && row.control_mode==='AUTO') ||
                    (s.pending.action==='SET_MANUAL' && row.control_mode==='MANUAL'))) {
                    s.pending.status='observed';
                    event('COMMAND_OBSERVED','Telemetry sau gửi lệnh cho thấy trạng thái phù hợp; không phải ACK có mã');
                }
            }
            state.mode=viewed; s=state[viewed];
        }
    } catch (err) {
        reject(err.message);
        // Restore viewed mode when parsing failed during an incoming telemetry packet.
        state.mode=viewedMode; s=state[state.mode];
    }
    return finish();

    function finish() {
        s=state[state.mode];
        for (const mode of ['live','demo']) {
            const part=state[mode];
            function record(kind,detail) {
                const e={timestamp:now,mode,device_id:C.device_id,kind,detail};
                part.events.push(e); part.events=part.events.slice(-C.max_events); logs.push({type:'event',...e});
            }
            if (part.pending?.status==='pending' && now-part.pending.sent_at>C.command_timeout_ms) {
                part.pending.status='timeout';record('COMMAND_TIMEOUT',part.pending.action+' — chưa xác nhận thực thi');
            }
            if (part.latest) {
                const isStale=now-part.lastSeen>C.stale_ms;
                if (isStale && part.wasStale!==true) record('OFFLINE','Telemetry quá hạn cập nhật');
                if (!isStale && part.wasStale===true) record('ONLINE','Đã nhận lại dữ liệu trực tiếp');
                part.wasStale=isStale;
                if(now-part.lastSeen>(C.watchdog_ms||30000) && !part.watchdogOffline){record('SYSTEM_OFFLINE','Watchdog không có telemetry quá30giây');part.watchdogOffline=true;}
                if(!isStale)part.watchdogOffline=false;
            }
            if (part.query && now-part.query.sent_at>10000) {part.query=null; notices.push('Database chưa phản hồi trong 10 giây');}
        }
        const d=s.latest;
        const stale=!!d && (now-s.lastSeen>C.stale_ms || s.availability==='off');
        const status=!d?'waiting':stale?'offline':!d.sensor_ok?'fault':s.anomaly?'anomaly':d.stock_qty===0?'empty':
            d.stock_percent===null?'unconfigured':s.low?'low':d.stock_percent<(C.warning_percent||30)?'warning':'normal';
        const mergedEvents=s.historySource==='database'?[...(s.dbEvents||[]),...s.events]:s.events;
        const eventKeys=new Set();
        const visibleEvents=mergedEvents.filter(e=>{const key=e.timestamp+'|'+e.kind+'|'+e.detail;if(eventKeys.has(key))return false;eventKeys.add(key);return true;}).sort((a,b)=>a.timestamp-b.timestamp).slice(-C.max_events);
        return {state, commands, logs, queries, model:{mode:state.mode, mqtt:state.live.mqtt, latest:d,
            age_s:d?Math.floor((now-s.lastSeen)/1000):null, stale, status, low:s.low, capacity:s.capacity,
            capacity_weight_kg:s.capacityWeight, anomaly:s.anomaly, availability:s.availability,
            network_state:s.availability==='off' || (!!d && now-s.lastSeen>(C.watchdog_ms||30000))?'OFFLINE':
                !d?'UNKNOWN':stale?'STALE':'ONLINE',
            command:s.pending, rejected:s.rejected, notices,
            history:s.historySource==='database'?(s.dbHistory||[]):s.history,
            events:visibleEvents,
            historySource:s.historySource, query:s.query||null, limits:{samples:C.max_samples,events:C.max_events},
            canCommand:!!d && !stale && d.sensor_ok && s.pending?.status!=='pending'}};
    }
}
if (typeof module !== 'undefined') module.exports = shelfEngine;
