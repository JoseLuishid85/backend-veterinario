const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/database');

class Jornada extends Model {}

Jornada.init({
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  name: {
    type: DataTypes.STRING(100), // nombre_jornada
    allowNull: false
  },
  date: {
    type: DataTypes.DATEONLY, // fecha de la jornada
    allowNull: false
  },
  type: {
    type: DataTypes.STRING(50), // ej: 'Vacunación', 'Esterilización'
    allowNull: true
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  state: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  }
}, {
  sequelize,
  modelName: 'Jornada',
  tableName: 'jornadas',
  timestamps: true,
});

module.exports = Jornada;