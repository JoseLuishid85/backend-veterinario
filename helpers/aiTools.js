const { Op } = require('sequelize');
const {
    PetHistory, OwnerHistory, MedicalRecord, Consultation,
    ConsultationTreatment, Product,
} = require('../models/associations');

const toDateOnly = (d) => {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function consultationDay(dateText, createdAt) {
    const text = String(dateText ?? '').trim();
    let y, m, d, match;
    if ((match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text))) [, y, m, d] = match.map(Number);
    else if ((match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(text))) {
        [, d, m, y] = match.map(Number); if (y < 100) y += 2000;
    }
    if (y) { const dt = new Date(y, m - 1, d); if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) return toDateOnly(dt); }
    return createdAt ? toDateOnly(new Date(createdAt)) : null;
}

const petOf = (c) => c.medicalRecord?.pet;
const ownerOf = (c) => petOf(c)?.owner;
const fullName = (o) => (o ? `${o.name || ''} ${o.lastName || ''}`.trim() : '');

const summarize = (c) => ({
    id: c.id,
    fecha: c.date,
    fechaISO: consultationDay(c.date, c.createdAt),
    mascota: petOf(c)?.name || null,
    especie: petOf(c)?.petType || null,
    propietario: fullName(ownerOf(c)) || null,
    telefono: ownerOf(c)?.phone || null,
    motivo: c.consultationReason || null,
    diagnostico: c.diagnosis || null,
    proceso: c.process || null,
    control: c.followUpDate || null,
    tratamiento: (c.treatments || []).map((t) => `${t.product?.name || ''}${t.route ? ` vía ${t.route}` : ''}${t.baseDose ? ` ${t.baseDose}` : ''}`).filter(Boolean),
});

async function listarConsultas({ filtro = 'recientes', mascota = null, limit = 10 }) {
    const today = toDateOnly(new Date());
    let where = { state: true };
    let order = [['createdAt', 'DESC']];

    if (filtro === 'controles') {
        where.followUpDate = { [Op.ne]: null, [Op.gte]: today };
        order = [['followUpDate', 'ASC']];
    }
    if (mascota) {
        const pet = await PetHistory.findOne({ where: { name: { [Op.like]: `%${mascota}%` } } });
        if (!pet) return { ok: false, msg: `No encontré ninguna mascota llamada "${mascota}".` };
        const mr = await MedicalRecord.findOne({ where: { petId: pet.id } });
        if (!mr) return { ok: false, msg: `No tengo historia clínica de ${pet.name}.` };
        where.medicalRecordId = mr.id;
    }

    const rows = await Consultation.findAll({
        where, order, limit: Math.min(Number(limit) || 10, 50),
        include: [
            { model: MedicalRecord, as: 'medicalRecord', include: [{ model: PetHistory, as: 'pet', include: [{ model: OwnerHistory, as: 'owner' }] }] },
            { model: ConsultationTreatment, as: 'treatments', include: [{ model: Product, as: 'product' }], separate: true }
        ],
    });

    const pool = filtro === 'recientes' || filtro === 'controles' || mascota
        ? rows
        : await Consultation.findAll({
            where: { state: true }, order: [['createdAt', 'DESC']], limit: 300,
            include: [
                { model: MedicalRecord, as: 'medicalRecord', include: [{ model: PetHistory, as: 'pet', include: [{ model: OwnerHistory, as: 'owner' }] }] },
                { model: ConsultationTreatment, as: 'treatments', include: [{ model: Product, as: 'product' }], separate: true }
            ],
        });

    let list = pool.map((c) => ({ c, day: consultationDay(c.date, c.createdAt) }));
    if (filtro === 'hoy') list = list.filter((x) => x.day === today);
    if (filtro === 'ayer') { const y = new Date(); y.setDate(y.getDate() - 1); list = list.filter((x) => x.day === toDateOnly(y)); }
    if (filtro === 'semana') { const mon = new Date(); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7)); list = list.filter((x) => x.day >= toDateOnly(mon) && x.day < today); }

    const n = Math.min(Number(limit) || 10, 50);
    return { ok: true, total: list.length, consultas: list.slice(0, n).map((x) => summarize(x.c)) };
}

async function detalleConsulta({ id = null, mascota = null }) {
    if (!id && !mascota) return { ok: false, msg: 'Necesito el id de la consulta o el nombre de la mascota.' };
    let where = { state: true };
    if (id) where.id = Number(id);
    if (mascota && !id) {
        const pet = await PetHistory.findOne({ where: { name: { [Op.like]: `%${mascota}%` } } });
        if (!pet) return { ok: false, msg: `No encontré a la mascota "${mascota}".` };
        const mr = await MedicalRecord.findOne({ where: { petId: pet.id } });
        if (!mr) return { ok: false, msg: `No tengo historia clínica de ${pet.name}.` };
        where.medicalRecordId = mr.id;
    }
    const c = await Consultation.findOne({
        where, order: [['createdAt', 'DESC']],
        include: [
            { model: MedicalRecord, as: 'medicalRecord', include: [{ model: PetHistory, as: 'pet', include: [{ model: OwnerHistory, as: 'owner' }] }] },
            { model: ConsultationTreatment, as: 'treatments', include: [{ model: Product, as: 'product' }], separate: true }
        ],
    });
    if (!c) return { ok: false, msg: 'No encontré esa consulta.' };
    return { ok: true, consulta: summarize(c) };
}

async function buscarMascota({ nombre }) {
    const pet = await PetHistory.findOne({ where: { name: { [Op.like]: `%${nombre}%` } }, include: [{ model: OwnerHistory, as: 'owner' }] });
    if (!pet) return { ok: false, msg: `No encontré a la mascota "${nombre}".` };
    return { ok: true, mascota: { id: pet.id, nombre: pet.name, especie: pet.petType, raza: pet.breed, nacimiento: pet.birthDate, propietario: fullName(pet.owner), telefono: pet.owner?.phone } };
}

async function resumenClinica() {
    const [pets, owners, consultations, todayCount] = await Promise.all([
        PetHistory.count({ where: { state: true } }),
        OwnerHistory.count({ where: { state: true } }),
        Consultation.count({ where: { state: true } }),
        listarConsultas({ filtro: 'hoy', limit: 1000 }).then((r) => r.total || 0),
    ]);
    return { ok: true, resumen: { mascotas: pets, propietarios: owners, consultasTotales: consultations, consultasHoy: todayCount } };
}

const REGISTRY = {
    listar_consultas: listarConsultas,
    detalle_consulta: detalleConsulta,
    buscar_mascota: buscarMascota,
    resumen_clinica: resumenClinica,
};

module.exports = { REGISTRY };