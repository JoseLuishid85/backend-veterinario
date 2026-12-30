const { Jornada, Consultation, MedicalRecord, PetHistory, OwnerHistory } = require('../models/associations');

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 1000;

// Crear una nueva jornada
const createJornada = async (req, res) => {
    const { name, date, type, description } = req.body;
    
    if (!name || !date) {
        return res.status(400).json({ msg: 'El nombre y la fecha son obligatorios' });
    }

    try {
        const jornada = await Jornada.create({
            name,
            date,
            type: type || 'General',
            description: description || null,
            state: true
        });
        res.status(201).json({ msg: 'Jornada registrada con éxito', jornada });
    } catch (error) {
        console.error('Error al crear jornada:', error);
        res.status(500).json({ msg: 'Error al registrar la jornada' });
    }
};

// Obtener todas las jornadas (incluye conteo y detalle de mascotas atendidas)
const getJornadas = async (req, res) => {
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, MAX_LIST_LIMIT)
        : DEFAULT_LIST_LIMIT;

    try {
        const jornadas = await Jornada.findAll({
            where: { state: true },
            order: [['date', 'DESC'], ['id', 'DESC']],
            limit,
            include: [{
                model: Consultation,
                as: 'consultations',
                attributes: ['id', 'date'],
                where: { state: true }, // Solo consultas activas
                required: false, // LEFT JOIN para incluir jornadas que aún no tienen mascotas
                include: [{
                    model: MedicalRecord,
                    as: 'medicalRecord',
                    attributes: ['id', 'petId'],
                    include: [{
                        model: PetHistory,
                        as: 'pet',
                        attributes: ['id', 'name', 'petType', 'breed'],
                        include: [{ 
                            model: OwnerHistory, 
                            as: 'owner', 
                            attributes: ['id', 'name', 'lastName', 'phone', 'idNumber'] 
                        }]
                    }]
                }]
            }]
        });
        res.json(jornadas);
    } catch (error) {
        console.error('Error al obtener jornadas:', error);
        res.status(500).json({ msg: 'Error al obtener las jornadas' });
    }
};

// Obtener una jornada específica por su ID
const getJornadaById = async (req, res) => {
    const { id } = req.params;
    try {
        const jornada = await Jornada.findByPk(id, {
            include: [{
                model: Consultation,
                as: 'consultations',
                attributes: ['id', 'date', 'findings', 'diagnosis'],
                where: { state: true },
                required: false,
                include: [{
                    model: MedicalRecord,
                    as: 'medicalRecord',
                    attributes: ['id', 'petId'],
                    include: [{
                        model: PetHistory,
                        as: 'pet',
                        attributes: ['id', 'name', 'petType', 'breed'],
                        include: [{ 
                            model: OwnerHistory, 
                            as: 'owner', 
                            attributes: ['id', 'name', 'lastName', 'phone', 'idNumber'] 
                        }]
                    }]
                }]
            }]
        });

        if (!jornada) {
            return res.status(404).json({ msg: `No existe una jornada con el id ${id}` });
        }
        res.json(jornada);
    } catch (error) {
        console.error('Error al obtener jornada por ID:', error);
        res.status(500).json({ msg: 'Error al obtener la jornada' });
    }
};

// Actualizar una jornada
const updateJornada = async (req, res) => {
    const { id } = req.params;
    const { name, date, type, description } = req.body;

    try {
        const jornada = await Jornada.findByPk(id);
        if (!jornada) {
            return res.status(404).json({ msg: `No existe una jornada con el id ${id}` });
        }

        await jornada.update({
            name: name !== undefined ? name : jornada.name,
            date: date !== undefined ? date : jornada.date,
            type: type !== undefined ? type : jornada.type,
            description: description !== undefined ? description : jornada.description
        });

        // Recargamos para devolver la data actualizada con relaciones si se desea, o solo el objeto
        const updatedJornada = await Jornada.findByPk(id);
        res.json({ msg: 'Jornada actualizada con éxito', jornada: updatedJornada });
    } catch (error) {
        console.error('Error al actualizar jornada:', error);
        res.status(500).json({ msg: 'Error al actualizar la jornada' });
    }
};

// Eliminar (desactivar) una jornada (Borrado lógico)
const deleteJornada = async (req, res) => {
    const { id } = req.params;
    try {
        const jornada = await Jornada.findByPk(id);
        if (!jornada) {
            return res.status(404).json({ msg: `No existe una jornada con el id ${id}` });
        }

        await jornada.update({ state: false });
        res.json({ msg: 'Jornada eliminada (desactivada) con éxito' });
    } catch (error) {
        console.error('Error al eliminar jornada:', error);
        res.status(500).json({ msg: 'Error al eliminar la jornada' });
    }
};

module.exports = {
    createJornada,
    getJornadas,
    getJornadaById,
    updateJornada,
    deleteJornada
};