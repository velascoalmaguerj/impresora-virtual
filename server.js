const net = require('net');
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const iconv = require('iconv-lite'); 

// 1. Servidor Web
const webServer = http.createServer((req, res) => {
    fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
        if (err) {
            res.writeHead(500);
            return res.end('Error cargando index.html');
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(data);
    });
});
webServer.listen(3000, () => {
    console.log('🌐 Web lista en: http://192.168.0.207:3000');
});

// 2. Servidor WebSocket
const wss = new WebSocket.Server({ port: 8080 });

// 3. Traductor ESC/POS (Con parche anti-saltos en QR)
function procesarEscPos(buffer) {
    let align = 'left'; 
    let html = `<div class="bloque-left">`; 
    let i = 0;
    let isBold = false, isTall = false, isWide = false, isInverse = false;
    let ignorarSiguienteSalto = false; // El guardián de las imágenes

    while (i < buffer.length) {
        let byte = buffer[i];

        // --- 🖼️ DECODIFICADOR DE IMÁGENES Y CÓDIGOS QR ---
        if (byte === 0x1B) { 
            if (buffer[i+1] === 0x2A) { // ESC *
                let m = buffer[i+2]; let nL = buffer[i+3]; let nH = buffer[i+4];
                let dots = nL + (nH * 256); let bytesPerCol = (m === 32 || m === 33) ? 3 : 1;
                let length = dots * bytesPerCol;
                let imgHex = buffer.slice(i+5, i+5+length).toString('hex');
                i += 5 + length;
                html += `<div class="img-slice"><canvas class="escpos-logo" width="${dots}" height="${bytesPerCol * 8}" data-bpc="${bytesPerCol}" data-hex="${imgHex}"></canvas></div>`;
                ignorarSiguienteSalto = true; // Evitar el <br> traicionero
                continue;
            }
        } 
        else if (byte === 0x1D) { 
            if (buffer[i+1] === 0x76 && buffer[i+2] === 0x30) { // GS v 0 (QR)
                let xL = buffer[i+4]; let xH = buffer[i+5]; let yL = buffer[i+6]; let yH = buffer[i+7];
                let xBytes = xL + (xH * 256); let yDots = yL + (yH * 256);
                let length = xBytes * yDots;
                let imgHex = buffer.slice(i+8, i+8+length).toString('hex');
                i += 8 + length;
                html += `<div class="img-slice"><canvas class="escpos-qr" width="${xBytes * 8}" height="${yDots}" data-xbytes="${xBytes}" data-hex="${imgHex}"></canvas></div>`;
                ignorarSiguienteSalto = true; // Evitar el <br> traicionero
                continue;
            }
            if (buffer[i+1] === 0x6B) { // Barras
                if (buffer[i+2] <= 6) { i += 3; while (buffer[i] !== 0x00 && i < buffer.length) i++; i++; }
                else { i += 4 + buffer[i+3]; }
                html += `<div style="text-align: center; color: #000; font-size: 16px; margin: 5px 0; font-weight: bold;">||||||||||||||||||||||||</div>`;
                continue;
            }
        }
        // --------------------------------------------------

        // --- PROCESAMIENTO DE TEXTO ---
        if (byte === 0x1B) { 
            if (buffer[i+1] === 0x61) { 
                let n = buffer[i+2]; align = 'left'; if (n === 1 || n === 49) align = 'center'; if (n === 2 || n === 50) align = 'right';
                html += `</div><div class="bloque-${align}">`; i += 3; continue;
            }
            if (buffer[i+1] === 0x21) { let n = buffer[i+2]; isBold = (n & 0x08) !== 0; isTall = (n & 0x10) !== 0; isWide = (n & 0x20) !== 0; i += 3; continue; }
            if (buffer[i+1] === 0x45) { isBold = buffer[i+2] === 1; i += 3; continue; }
            if (buffer[i+1] === 0x40) { isBold = false; isTall = false; isWide = false; isInverse = false; align = 'left'; html += `</div><div class="bloque-left">`; i += 2; continue; }
            if ([0x33, 0x4A, 0x64].includes(buffer[i+1])) i += 3; else i += 2;
        } 
        else if (byte === 0x1D) { 
            if (buffer[i+1] === 0x42) { isInverse = (buffer[i+2] & 0x01) !== 0; i += 3; continue; }
            if (buffer[i+1] === 0x21) { let n = buffer[i+2]; isTall = (n & 0x0F) !== 0; isWide = ((n & 0xF0) >> 4) !== 0; i += 3; continue; }
            if (buffer[i+1] === 0x56) { html += '<div class="corte-papel">✂ - - - - - - - - - - - - ✂</div>'; i += 3; continue; }
            if ([0x48, 0x66, 0x68, 0x77].includes(buffer[i+1])) i += 3; else i += 2;
        } 
        else if (byte === 0x0A) { 
            // Si venimos de una imagen, matamos este salto de línea y lo perdonamos.
            if (ignorarSiguienteSalto) { ignorarSiguienteSalto = false; i++; continue; }
            html += '<br>'; i++; 
        } 
        else if (byte === 0x0D) { i++; } 
        else if (byte >= 0x20 && byte <= 0xFF) { 
            ignorarSiguienteSalto = false; // Si hay texto, apagamos el escudo
            let char = iconv.decode(Buffer.from([byte]), 'cp858');
            if (char === '<') char = '&lt;'; else if (char === '>') char = '&gt;'; else if (char === ' ') char = '&nbsp;'; 
            let classes = [];
            if (isBold) classes.push('negrita'); if (isTall) classes.push('alta'); if (isWide) classes.push('ancha'); if (isInverse) classes.push('inverso');
            if (classes.length > 0) { html += `<span class="${classes.join(' ')}">${char}</span>`; } else { html += char; }
            i++;
        } else { i++; }
    }
    html += '</div>'; return html;
}

// 4. Configuración de Múltiples Impresoras (Con Buffer Acumulativo)
const impresoras = [
    { ip: '192.168.0.207', nombre: 'TICKETS CAJA', color: '#3498db' },    
    { ip: '192.168.0.208', nombre: 'COMANDA COCINA', color: '#e74c3c' },  
    { ip: '192.168.0.209', nombre: 'COMANDA BEBIDAS', color: '#9b59b6' }, 
    { ip: '192.168.0.210', nombre: 'BOLETOS ENTRADAS', color: '#f39c12' } 
];

impresoras.forEach(impresora => {
    const printerServer = net.createServer((socket) => {
        
        let bufferAcumulado = Buffer.alloc(0);
        let timerProcesamiento = null;

        socket.on('data', (chunk) => {
            // 1. Engaño de Estado: Respondemos de inmediato si HIOPOS pregunta si estamos vivos
            let pideEstado = false;
            for (let i = 0; i < chunk.length - 1; i++) {
                if ((chunk[i] === 0x10 && chunk[i+1] === 0x04) || (chunk[i] === 0x1B && chunk[i+1] === 0x76)) { 
                    pideEstado = true; break; 
                }
            }
            if (pideEstado) socket.write(Buffer.from([0x16, 0x12, 0x00, 0x00]));

            // 2. Acumulamos el pedacito de red que acaba de llegar
            bufferAcumulado = Buffer.concat([bufferAcumulado, chunk]);

            // 3. Reiniciamos el reloj. Si pasan 300ms sin recibir datos, asumimos que el ticket terminó.
            clearTimeout(timerProcesamiento);
            timerProcesamiento = setTimeout(() => {
                
                // Procesamos el ticket ENTERO de una sola vez
                const ticketHTML = procesarEscPos(bufferAcumulado);
                
                // Filtro para no imprimir tickets vacíos
                const textoPuro = ticketHTML.replace(/<[^>]*>?/gm, '').replace(/&nbsp;/g, '').trim();

                if (textoPuro.length > 0 || ticketHTML.includes('corte-papel') || ticketHTML.includes('canvas')) {
                    const paquete = JSON.stringify({
                        area: impresora.nombre,
                        color: impresora.color,
                        html: ticketHTML
                    });

                    wss.clients.forEach((client) => {
                        if (client.readyState === WebSocket.OPEN) {
                            client.send(paquete);
                        }
                    });
                }

                // Vaciamos la memoria para el próximo ticket
                bufferAcumulado = Buffer.alloc(0); 
                
            }, 300); // 300ms de espera mágica
        });
    });

    printerServer.listen(9100, impresora.ip, () => { console.log(`✅ ${impresora.nombre} lista en ${impresora.ip}:9100`); });
    printerServer.on('error', (err) => { console.error(`❌ Error en ${impresora.nombre}: ${err.message}`); });
});