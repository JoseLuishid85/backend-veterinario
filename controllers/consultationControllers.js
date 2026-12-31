const { Op } = require('sequelize');
const sequelize = require('../config/database');
const {
    PetHistory,
    MedicalRecord,
    Consultation,
    OwnerHistory,
    Organ,
    ConsultationOrgan,
    ComplementaryTest,
    ConsultationComplementaryTest,
    Product,
    ConsultationTreatment,
    ConsultationTestFile,
    Jornada
} = require('../models/associations');
const { toPublicPath, removeUploadedFiles, discardUploadedFiles } = require('../helpers/files');

const TEST_FILES_FOLDER = 'tests';

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 1000;

// Includes para traer el detalle (organos, pruebas y tratamiento) con el nombre del catalogo
const DETAIL_INCLUDES = [
    {
        model: ConsultationOrgan,
        as: 'organs',
        attributes: ['id', 'organId', 'result'],
        include: [{ model: Organ, as: 'organ', attributes: ['id', 'name'] }]
    },
    {
        model: ConsultationComplementaryTest,
        as: 'complementaryTests',
        attributes: ['id', 'complementaryTestId', 'detail'],
        include: [{ model: ComplementaryTest, as: 'test', attributes: ['id', 'name'] }]
    },
    {
        model: ConsultationTreatment,
        as: 'treatments',
        attributes: ['id', 'productId', 'baseDose', 'presentation', 'route', 'frequencyDuration'],
        include: [{ model: Product, as: 'product', attributes: ['id', 'name'] }],
        separate: true,
        order: [['id', 'ASC']]
    },
    {
        model: ConsultationTestFile,
        as: 'testFiles',
        attributes: ['id', 'consultationId', 'complementaryTestId', 'filePath', 'originalName', 'mimeType', 'size', 'createdAt'],
        separate: true,
        order: [['id', 'ASC']]
    }
];

// Guarda (reemplaza) el detalle de organos y pruebas de una consulta.
//   organs:             [{ organId, result: 'N' | 'AN' | 'NE' }]   (NE no se guarda)
//   complementaryTests: [{ complementaryTestId, detail }]          (solo las marcadas)
//   treatment:          [{ productId, baseDose, presentation, route, frequencyDuration }] (solo filas con producto)
// Si alguno no viene como arreglo, ese detalle no se toca.
// Devuelve las rutas de archivos adjuntos que quedaron huerfanos (pruebas desmarcadas) para
// borrarlos del disco DESPUES de confirmar la transaccion.
async function saveConsultationDetails(consultationId, { organs, complementaryTests, treatment }, transaction) {
    const orphanFiles = [];

    if (Array.isArray(organs)) {
        await ConsultationOrgan.destroy({ where: { consultationId }, transaction });
        const rows = organs
            .filter((o) => o?.organId && ['N', 'AN'].includes(o.result))
            .map((o) => ({ consultationId, organId: o.organId, result: o.result }));
        if (rows.length) await ConsultationOrgan.bulkCreate(rows, { transaction });
    }

    if (Array.isArray(complementaryTests)) {
        await ConsultationComplementaryTest.destroy({ where: { consultationId }, transaction });
        const rows = complementaryTests
            .filter((t) => t?.complementaryTestId)
            .map((t) => ({ consultationId, complementaryTestId: t.complementaryTestId, detail: t.detail || null }));
        if (rows.length) await ConsultationComplementaryTest.bulkCreate(rows, { transaction });

        // Los archivos de las pruebas que se desmarcaron se eliminan
        const keptTestIds = rows.map((r) => r.complementaryTestId);
        const orphanWhere = {
            consultationId,
            ...(keptTestIds.length ? { complementaryTestId: { [Op.notIn]: keptTestIds } } : {})
        };
        const orphans = await ConsultationTestFile.findAll({ where: orphanWhere, attributes: ['id', 'filePath'], transaction });
        if (orphans.length) {
            await ConsultationTestFile.destroy({ where: { id: orphans.map((f) => f.id) }, transaction });
            orphanFiles.push(...orphans.map((f) => f.filePath));
        }
    }

    if (Array.isArray(treatment)) {
        await ConsultationTreatment.destroy({ where: { consultationId }, transaction });
        const clean = (v) => (typeof v === 'string' ? v.trim() : v) || null;
        const rows = treatment
            .filter((t) => t?.productId)
            .map((t) => ({
                consultationId,
                productId: t.productId,
                baseDose: clean(t.baseDose),
                presentation: clean(t.presentation),
                route: clean(t.route),
                frequencyDuration: clean(t.frequencyDuration)
            }));
        if (rows.length) await ConsultationTreatment.bulkCreate(rows, { transaction });
    }

    return orphanFiles;
}

// Campos obligatorios de una consulta: fecha y motivo
function validateRequired(data) {
    const missing = [];
    if (!String(data.date ?? '').trim()) missing.push('fecha');
    if (!String(data.consultationReason ?? '').trim()) missing.push('motivo de la consulta');
    if (missing.length) return `Campos obligatorios: ${missing.join(' y ')}`;
    if (data.followUpDate && !isValidDateOnly(data.followUpDate)) return 'La fecha del control no es válida';
    return null;
}

// "YYYY-MM-DD" que corresponde a una fecha real
function isValidDateOnly(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
    if (!match) return false;
    const [, y, m, d] = match.map(Number);
    const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

// Fecha local "YYYY-MM-DD" (para comparar con columnas DATEONLY)
function toDateOnly(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Consulta reagendada: sin fecha se limpia tambien el motivo del control
const pickFollowUp = (data) => {
    const followUpDate = data.followUpDate || null;
    const note = typeof data.followUpNote === 'string' ? data.followUpNote.trim() : '';
    return { followUpDate, followUpNote: followUpDate && note ? note.slice(0, 255) : null };
};

// Datos anamnesicos que viven en la historia medica (se actualizan desde el formulario de consulta)
const pickAnamnesis = (data) => ({
    dewormingDate: data.dewormingDate,
    dewormingProduct: data.dewormingProduct,
    vaccines: data.vaccines,
    previousDiseases: data.previousDiseases,
    diet: data.diet,
    reproductiveStatus: data.reproductiveStatus,
    lastHeatDate: data.lastHeatDate,
    lastDeliveryDate: data.lastDeliveryDate
});

const createConsultation = async (req, res) => {
    const data = req.body;

    const validationError = validateRequired(data);
    if (validationError) {
        return res.status(400).json({ msg: validationError });
    }

    try {
        const pet = await PetHistory.findByPk(data.petId);
        if (!pet) {
            return res.status(404).json({ msg: `No existe una mascota con el id ${data.petId}` });
        }

        const { consultation, medicalRecord } = await sequelize.transaction(async (transaction) => {
            // 1. Obtener (o crear) la historia medica de la mascota
            const [medicalRecord] = await MedicalRecord.findOrCreate({
                where: { petId: data.petId },
                defaults: { petId: data.petId },
                transaction
            });

            // 2. Actualizar los datos anamnesicos con lo enviado en el formulario
            await medicalRecord.update(pickAnamnesis(data), { transaction });

            // 3. Crear el registro de la consulta
            const consultation = await Consultation.create({
                medicalRecordId: medicalRecord.id,
                date: data.date,
                symptomsDate: data.symptomsDate,
                consultationReason: data.consultationReason,
                temperature: data.temperature,
                weight: data.weight,
                lymphNodes: data.lymphNodes,
                mucosa: data.mucosa,
                demeanor: data.demeanor,
                demeanorOther: data.demeanorOther,
                findings: data.findings,
                diagnosis: data.diagnosis,
                process: data.process,
                jornadaId: data.jornadaId || null,
                ...pickFollowUp(data)
            }, { transaction });

            // 4. Detalle de organos, pruebas complementarias y tratamiento
            await saveConsultationDetails(consultation.id, data, transaction);

            return { consultation, medicalRecord };
        });

        const newConsultation = await Consultation.findByPk(consultation.id, { include: DETAIL_INCLUDES });

        res.status(201).json({
            msg: 'Consulta registrada con éxito',
            consultation: newConsultation,
            medicalRecord
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: 'Error al procesar datos' });
    }
};

// Interpreta la fecha de la consulta (texto libre) y la devuelve como "YYYY-MM-DD".
// Acepta "dd/mm/aaaa", "d-m-aa", "dd.mm.aaaa" y "aaaa-mm-dd". Si el texto no es una fecha
// (ej. "hace 3 dias") se usa la fecha en que se registro la consulta.
function consultationDay(dateText, createdAt) {
    const text = String(dateText ?? '').trim();
    let y, m, d;
    let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
    if (match) {
        [, y, m, d] = match.map(Number);
    } else if ((match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(text))) {
        [, d, m, y] = match.map(Number);
        if (y < 100) y += 2000;
    }
    if (y) {
        const date = new Date(y, m - 1, d);
        if (date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d) {
            return toDateOnly(date);
        }
    }
    return createdAt ? toDateOnly(new Date(createdAt)) : null;
}

// GET /consultation
//   Todos los filtros por dia usan la FECHA DE LA CONSULTA (campo "date"), no la fecha de registro.
//   ?today=true  -> solo las consultas de hoy
//   ?yesterday=true -> solo las consultas de ayer (para el seguimiento)
//   ?week=true   -> consultas de esta semana, del lunes hasta ayer (seguimiento del sabado)
//   ?followUp=true -> solo consultas reagendadas con control desde hoy en adelante (orden: el mas proximo primero)
//   sin filtro   -> las mas recientes por fecha de consulta
//   ?limit=N     -> cantidad maxima (por defecto 20, hasta 1000)
// Cada consulta devuelta incluye "consultationDay" ("YYYY-MM-DD") con la fecha interpretada.
const getConsultations = async (req, res) => {
    const isFollowUp = req.query.followUp === 'true';

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const today = toDateOnly(todayStart);

    // Rango [from, to) de dias (como "YYYY-MM-DD") segun el filtro pedido
    let range = null;
    if (req.query.today === 'true') {
        const tomorrow = new Date(todayStart);
        tomorrow.setDate(tomorrow.getDate() + 1);
        range = { from: today, to: toDateOnly(tomorrow) };
    } else if (req.query.yesterday === 'true') {
        const yesterday = new Date(todayStart);
        yesterday.setDate(yesterday.getDate() - 1);
        range = { from: toDateOnly(yesterday), to: today };
    } else if (req.query.week === 'true') {
        // Desde el lunes de esta semana hasta ayer (el domingo cuenta como fin de la semana que termina)
        const monday = new Date(todayStart);
        monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
        range = { from: toDateOnly(monday), to: today };
    }

    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, MAX_LIST_LIMIT)
        : DEFAULT_LIST_LIMIT;

    try {
        let ids;
        const dayById = new Map();

        if (isFollowUp) {
            // Solo las que tienen activado "Reagendar consulta" (followUpDate no nulo) y el control aun no paso
            const rows = await Consultation.findAll({
                where: { state: true, jornadaId: null, followUpDate: { [Op.ne]: null, [Op.gte]: today } },

                attributes: ['id', 'date', 'createdAt'],
                order: [['followUpDate', 'ASC'], ['id', 'ASC']],
                limit
            });
            rows.forEach((r) => dayById.set(r.id, consultationDay(r.date, r.createdAt)));
            ids = rows.map((r) => r.id);
        } else {
            // La fecha de consulta es texto libre: se interpreta aqui para filtrar y ordenar
            const rows = await Consultation.findAll({
                where: { state: true, jornadaId: null },
                attributes: ['id', 'date', 'createdAt'],
                raw: true
            });
            const dated = rows
                .map((r) => ({ id: r.id, day: consultationDay(r.date, r.createdAt), createdAt: new Date(r.createdAt) }))
                .filter((r) => !range || (r.day && r.day >= range.from && r.day < range.to))
                // Mas nueva primero; en el mismo dia, la ultima registrada primero
                .sort((a, b) => (b.day || '').localeCompare(a.day || '') || (b.createdAt - a.createdAt) || (b.id - a.id))
                .slice(0, limit);
            dated.forEach((r) => dayById.set(r.id, r.day));
            ids = dated.map((r) => r.id);
        }

        if (ids.length === 0) return res.json([]);

        const found = await Consultation.findAll({
            where: { id: ids },
            include: [
                {
                    model: MedicalRecord,
                    as: 'medicalRecord',
                    attributes: ['id', 'petId'],
                    include: [
                        {
                            model: PetHistory,
                            as: 'pet',
                            attributes: ['id', 'name', 'petType'],
                            include: [
                                { model: OwnerHistory, as: 'owner', attributes: ['id', 'name', 'lastName', 'phone'] }
                            ]
                        }
                    ]
                }
            ]
        });

        // Se respeta el orden calculado arriba y se agrega la fecha interpretada
        const byId = new Map(found.map((c) => [c.id, c]));
        const consultations = ids
            .map((id) => byId.get(id))
            .filter(Boolean)
            .map((c) => ({ ...c.toJSON(), consultationDay: dayById.get(c.id) }));
        res.json(consultations);
    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: 'Error al obtener las consultas' });
    }
};

const getConsultationById = async (req, res) => {
    const { id } = req.params;
    try {
        const consultation = await Consultation.findByPk(id, {
            include: [
                {
                    model: Jornada,
                    as: 'jornada',
                    attributes: ['id', 'name', 'date', 'type']
                },
                {
                    model: MedicalRecord,
                    as: 'medicalRecord',
                    include: [
                        {
                            model: PetHistory,
                            as: 'pet',
                            include: [{ model: OwnerHistory, as: 'owner' }]
                        }
                    ]
                },
                ...DETAIL_INCLUDES
            ]
        });

        if (!consultation) {
            return res.status(404).json({ msg: `No existe una consulta con el id ${id}` });
        }
        res.json(consultation);
    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: 'Error al obtener la consulta' });
    }
};

const updateConsultation = async (req, res) => {
    const { id } = req.params;
    const data = req.body;

    const validationError = validateRequired(data);
    if (validationError) {
        return res.status(400).json({ ok: false, msg: validationError });
    }

    try {
        const consultation = await Consultation.findByPk(id);
        if (!consultation) {
            return res.status(404).json({ ok: false, msg: `No existe una consulta con el id ${id}` });
        }

        const orphanFiles = await sequelize.transaction(async (transaction) => {
            await consultation.update({
                jornadaId: data.jornadaId !== undefined ? data.jornadaId : consultation.jornadaId,
                date: data.date,
                symptomsDate: data.symptomsDate,
                consultationReason: data.consultationReason,
                temperature: data.temperature,
                weight: data.weight,
                lymphNodes: data.lymphNodes,
                mucosa: data.mucosa,
                demeanor: data.demeanor,
                demeanorOther: data.demeanorOther,
                findings: data.findings,
                diagnosis: data.diagnosis,
                process: data.process,
                ...pickFollowUp(data)
            }, { transaction });

            const orphans = await saveConsultationDetails(consultation.id, data, transaction);

            // Los anamnesicos se guardan en la historia medica de la mascota
            await MedicalRecord.update(pickAnamnesis(data), {
                where: { id: consultation.medicalRecordId },
                transaction
            });

            return orphans;
        });

        await removeUploadedFiles(orphanFiles);

        const updatedConsultation = await Consultation.findByPk(id, { include: DETAIL_INCLUDES });
        res.json({ ok: true, consultation: updatedConsultation });
    } catch (error) {
        console.error(error);
        res.status(500).json({ ok: false, msg: 'Error al procesar datos' });
    }
};

// DELETE /consultation/:id
// Eliminacion DEFINITIVA: borra la consulta y todo su detalle (organos, pruebas complementarias,
// tratamiento y archivos adjuntos, tambien del disco). No se puede recuperar.
const deleteConsultation = async (req, res) => {
    const { id } = req.params;
    try {
        const consultation = await Consultation.findByPk(id, { attributes: ['id'] });
        if (!consultation) {
            return res.status(404).json({ ok: false, msg: `No existe una consulta con el id ${id}` });
        }

        const filePaths = await sequelize.transaction(async (transaction) => {
            const where = { consultationId: consultation.id };
            const files = await ConsultationTestFile.findAll({ where, attributes: ['filePath'], transaction });
            await ConsultationTestFile.destroy({ where, transaction });
            await ConsultationOrgan.destroy({ where, transaction });
            await ConsultationComplementaryTest.destroy({ where, transaction });
            await ConsultationTreatment.destroy({ where, transaction });
            await consultation.destroy({ transaction });
            return files.map((f) => f.filePath);
        });

        // Los archivos se borran del disco solo despues de confirmar la transaccion
        await removeUploadedFiles(filePaths);

        res.json({ ok: true, msg: 'Consulta eliminada con éxito' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ ok: false, msg: 'Error al eliminar la consulta' });
    }
};

// POST /consultation/:id/test-files   (multipart: complementaryTestId + files[])
// Adjunta archivos (PDF o imagen) a una prueba complementaria marcada en la consulta.
const uploadTestFiles = async (req, res) => {
    const { id } = req.params;
    const files = req.files || [];
    const complementaryTestId = Number.parseInt(req.body.complementaryTestId, 10);

    const reject = async (status, msg) => {
        await discardUploadedFiles(TEST_FILES_FOLDER, files);
        return res.status(status).json({ ok: false, msg });
    };

    try {
        if (files.length === 0) return reject(400, 'No se recibió ningún archivo');
        if (!Number.isInteger(complementaryTestId)) return reject(400, 'Debe indicar la prueba complementaria');

        const consultation = await Consultation.findByPk(id, { attributes: ['id'] });
        if (!consultation) return reject(404, `No existe una consulta con el id ${id}`);

        // Solo se adjuntan archivos a pruebas marcadas en esta consulta
        const testInConsultation = await ConsultationComplementaryTest.findOne({
            where: { consultationId: consultation.id, complementaryTestId }
        });
        if (!testInConsultation) return reject(400, 'La prueba no está marcada en esta consulta');

        const created = await ConsultationTestFile.bulkCreate(files.map((file) => ({
            consultationId: consultation.id,
            complementaryTestId,
            filePath: toPublicPath(TEST_FILES_FOLDER, file),
            // multer entrega el nombre original en latin1; se pasa a utf8 para conservar acentos
            originalName: Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 255),
            mimeType: file.mimetype,
            size: file.size
        })));

        res.status(201).json({ ok: true, files: created });
    } catch (error) {
        console.error(error);
        await discardUploadedFiles(TEST_FILES_FOLDER, files);
        res.status(500).json({ ok: false, msg: 'Error al guardar los archivos' });
    }
};

// DELETE /consultation/test-files/:fileId
const deleteTestFile = async (req, res) => {
    const { fileId } = req.params;
    try {
        const file = await ConsultationTestFile.findByPk(fileId);
        if (!file) {
            return res.status(404).json({ ok: false, msg: 'El archivo no existe' });
        }
        await file.destroy();
        await removeUploadedFiles([file.filePath]);
        res.json({ ok: true, msg: 'Archivo eliminado' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ ok: false, msg: 'Error al eliminar el archivo' });
    }
};

// POST /consultation/jornada (multipart: campos de texto + signature)
const createJornadaConsultation = async (req, res) => {
    const data = req.body;  // Multer parsea los campos de texto
    const file = req.file;  // Y el archivo de firma

    // Validación de campos obligatorios
    if (!data.petId || !data.date || !data.consultationReason || !data.jornadaId) {
        // Si hay archivo, borrarlo
        if (file) await discardUploadedFiles('signatures', [file]);
        return res.status(400).json({
            msg: 'Campos obligatorios: petId, date, consultationReason, jornadaId'
        });
    }

    try {
        const pet = await PetHistory.findByPk(data.petId);
        if (!pet) {
            if (file) await discardUploadedFiles('signatures', [file]);
            return res.status(404).json({ msg: `No existe una mascota con el id ${data.petId}` });
        }

        const jornada = await Jornada.findByPk(data.jornadaId);
        if (!jornada) {
            if (file) await discardUploadedFiles('signatures', [file]);
            return res.status(404).json({ msg: `No existe una jornada con el id ${data.jornadaId}` });
        }

        const { consultation, medicalRecord } = await sequelize.transaction(async (transaction) => {
            // 1. Obtener (o crear) la historia médica
            const [medicalRecord] = await MedicalRecord.findOrCreate({
                where: { petId: data.petId },
                defaults: { petId: data.petId },
                transaction
            });

            // 2. Actualizar anamnésicos
            await medicalRecord.update(pickAnamnesis(data), { transaction });

            // 3. Procesar la firma si viene
            let signaturePath = null;
            if (file) {
                signaturePath = toPublicPath('signatures', file);
            }

            // 4. Crear la consulta con la firma
            const consultation = await Consultation.create({
                medicalRecordId: medicalRecord.id,
                date: data.date,
                consultationReason: data.consultationReason,
                jornadaId: data.jornadaId,
                signaturePath,  // ✅ Aquí va la firma
                ...pickFollowUp(data)
            }, { transaction });

            return { consultation, medicalRecord };
        });

        const newConsultation = await Consultation.findByPk(consultation.id, {
            include: [
                {
                    model: MedicalRecord,
                    as: 'medicalRecord',
                    include: [
                        {
                            model: PetHistory,
                            as: 'pet',
                            include: [{ model: OwnerHistory, as: 'owner' }]
                        }
                    ]
                },
                {
                    model: Jornada,
                    as: 'jornada',
                    attributes: ['id', 'name', 'date', 'type']
                }
            ]
        });

        res.status(201).json({
            msg: 'Consulta de jornada registrada con éxito',
            consultation: newConsultation,
            medicalRecord
        });
    } catch (error) {
        console.error('Error al crear consulta de jornada:', error);
        if (file) await discardUploadedFiles('signatures', [file]);
        res.status(500).json({ msg: 'Error al registrar la consulta de jornada' });
    }
};


// PUT /consultation/jornada/:id (multipart: campos de texto + signature opcional)
const updateJornadaConsultation = async (req, res) => {
    const { id } = req.params;
    const data = req.body;
    const file = req.file;

    try {
        const consultation = await Consultation.findByPk(id);
        if (!consultation) {
            if (file) await discardUploadedFiles('signatures', [file]);
            return res.status(404).json({ ok: false, msg: `No existe una consulta con el id ${id}` });
        }

        // Verificar que sea una consulta de jornada
        if (!consultation.jornadaId) {
            if (file) await discardUploadedFiles('signatures', [file]);
            return res.status(400).json({ ok: false, msg: 'Esta consulta no es de jornada' });
        }


        await sequelize.transaction(async (transaction) => {
            // 1. Actualizar campos de la consulta
            const updateFields = {
                date: data.date || consultation.date,
                consultationReason: data.consultationReason || consultation.consultationReason, 
            };

            // 2. Si viene archivo nuevo, reemplazar la firma (borrar la anterior del disco)
            if (file) {
                if (consultation.signaturePath) {
                    await removeUploadedFiles([consultation.signaturePath]);
                }
                updateFields.signaturePath = toPublicPath('signatures', file);
            }

            await consultation.update(updateFields, { transaction });

            // 3. Actualizar detalle (organos y tratamiento)
            await saveConsultationDetails(consultation.id, transaction);

            // 4. Actualizar anamnésicos en la historia médica
            await MedicalRecord.update(pickAnamnesis(data), {
                where: { id: consultation.medicalRecordId },
                transaction
            });
        });

        // Devolver la consulta actualizada con todas las relaciones
        const updated = await Consultation.findByPk(id, {
            include: [
                {
                    model: MedicalRecord,
                    as: 'medicalRecord',
                    include: [
                        {
                            model: PetHistory,
                            as: 'pet',
                            include: [{ model: OwnerHistory, as: 'owner' }]
                        }
                    ]
                },
                {
                    model: Jornada,
                    as: 'jornada',
                    attributes: ['id', 'name', 'date', 'type']
                },
                ...DETAIL_INCLUDES
            ]
        });

        res.json({
            ok: true,
            msg: 'Consulta de jornada actualizada con éxito',
            consultation: updated
        });
    } catch (error) {
        console.error('Error al actualizar consulta de jornada:', error);
        if (file) await discardUploadedFiles('signatures', [file]);
        res.status(500).json({ ok: false, msg: 'Error al actualizar la consulta de jornada' });
    }
};


module.exports = {
    DETAIL_INCLUDES,
    uploadTestFiles,
    deleteTestFile,
    createConsultation,
    getConsultations,
    getConsultationById,
    updateConsultation,
    deleteConsultation,
    createJornadaConsultation,
    updateJornadaConsultation
};
