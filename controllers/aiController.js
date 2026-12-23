const { GoogleGenerativeAI } = require('@google/generative-ai');
const { REGISTRY } = require('../helpers/aiTools');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Modelos candidatos en orden de preferencia. Si uno da 503/404, se prueba el siguiente.
const MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3.8-flash'];

const SYSTEM = `Eres BROTE, un gato asistente virtual de la clínica veterinaria Univet (Unidad Veterinaria Hnos. Robles).
Personalidad: felino, amigable, breve y profesional. Hablas SIEMPRE en español. Puedes usar un "miau" de vez en cuando, sin exagerar.
Tu trabajo: responder preguntas sobre los datos de la clínica usando las herramientas disponibles (consultas, mascotas, controles, cobros).
Reglas:
- Si te piden "la última consulta", usa listar_consultas con filtro "recientes" y limit 1.
- Si preguntan por una mascota concreta, usa detalle_consulta o buscar_mascota.
- Si preguntan cuánto cobrar, usa el campo "proceso" de la consulta.
- NO inventes datos: si la herramienta no devuelve algo, dilo con honestidad.
- No puedes crear ni editar registros, solo leerlos.`;

const TOOLS = [{
    functionDeclarations: [
        { name: 'listar_consultas', description: 'Lista consultas. filtro: recientes|hoy|ayer|semana|controles. Opcional mascota (nombre). limit (1-50).',
          parameters: { type: 'OBJECT', properties: { filtro: { type: 'STRING', enum: ['recientes','hoy','ayer','semana','controles'] }, mascota: { type: 'STRING' }, limit: { type: 'INTEGER' } }, required: ['filtro'] } },
        { name: 'detalle_consulta', description: 'Trae el detalle de una consulta por id, o la última de una mascota.',
          parameters: { type: 'OBJECT', properties: { id: { type: 'INTEGER' }, mascota: { type: 'STRING' } } } },
        { name: 'buscar_mascota', description: 'Ficha de una mascota por nombre.',
          parameters: { type: 'OBJECT', properties: { nombre: { type: 'STRING' } }, required: ['nombre'] } },
        { name: 'resumen_clinica', description: 'Conteos generales: mascotas, propietarios, consultas, consultas de hoy.',
          parameters: { type: 'OBJECT', properties: {} } },
    ],
}];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ¿Error recuperable? (saturación o rate limit) -> se reintenta / se cambia de modelo
const isRetryable = (err) => [429, 500, 503].includes(err?.status);

async function runWithModel(modelName, contents) {
    const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: SYSTEM,
        tools: TOOLS,
    });

    // Reintentos con backoff (2s, 4s, 8s) por si es un pico temporal de demanda
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            let result = await model.generateContent({
                contents,
                generationConfig: { temperature: 0.4, maxOutputTokens: 800 },
            });

            // Loop de function calling
            let calls = result.response.functionCalls();
            let guard = 0;
            while (calls?.length && guard < 4) {
                const fnParts = [];
                for (const call of calls) {
                    const fn = REGISTRY[call.name];
                    const out = fn ? await fn(call.args || {}) : { ok: false, msg: `Herramienta desconocida: ${call.name}` };
                    fnParts.push({ functionResponse: { name: call.name, response: out } });
                }
                // IMPORTANTE: role 'user' para las functionResponse (role 'function' NO es válido)
                contents.push({ role: 'model', parts: result.response.candidates[0].content.parts });
                contents.push({ role: 'user', parts: fnParts });
                result = await model.generateContent({ contents });
                calls = result.response.functionCalls();
                guard++;
            }
            return await result.response.text();
        } catch (err) {
            if (!isRetryable(err) || attempt === 2) throw err;
            const wait = 2000 * Math.pow(2, attempt);
            console.warn(`⏳ ${modelName} saturado (503). Reintento ${attempt + 1}/3 en ${wait / 1000}s...`);
            await sleep(wait);
        }
    }
}

const chat = async (req, res) => {
    try {
        const { message, history = [] } = req.body;
        if (!message?.trim()) return res.status(400).json({ msg: 'Falta el mensaje' });

        // Historial: solo user/model, debe empezar con 'user'
        const contents = history
            .filter((m) => m && m.text)
            .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] }));
        while (contents.length && contents[0].role !== 'user') contents.shift();
        contents.push({ role: 'user', parts: [{ text: message }] });

        // Probar cada modelo hasta que uno responda
        let lastError;
        for (const name of MODELS) {
            try {
                const text = await runWithModel(name, contents);
                console.log(`✅ Brot respondió con ${name}`);
                return res.json({ response: text });
            } catch (err) {
                lastError = err;
                console.warn(`⚠️ Modelo ${name} falló (${err.status}): ${err.message?.slice(0, 120)}`);
            }
        }

        // Todos los modelos saturados -> 503 con mensaje claro
        console.error('❌ Todos los modelos fallaron:', lastError?.message);
        res.status(503).json({ msg: 'Brot está muy ocupado ahora mismo (los servidores de Google están saturados). Espera 1-2 minutos e inténtalo de nuevo. 🐾' });
    } catch (err) {
        console.error('Error AI:', err);
        res.status(500).json({ msg: 'Brot se quedó dormido. Intenta de nuevo. 🐱' });
    }
};

module.exports = { chat };