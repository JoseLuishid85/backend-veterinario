const express = require('express');
const checkAuth = require('../middlewares/validar-token.js');
const { 
    createJornada, 
    getJornadas, 
    getJornadaById, 
    updateJornada, 
    deleteJornada 
} = require('../controllers/jornadaControllers.js');

const routes = express.Router();

// Rutas protegidas por token
routes.post('/', checkAuth, createJornada);
routes.get('/', checkAuth, getJornadas);
routes.get('/:id', checkAuth, getJornadaById);
routes.put('/:id', checkAuth, updateJornada);
routes.delete('/:id', checkAuth, deleteJornada);

module.exports = routes;