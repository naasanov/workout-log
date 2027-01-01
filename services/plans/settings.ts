// Plan entities of the settings on the users row: units and the assistant instructions.
import { updateUnitSettings, weightUnitSchema } from '../units';
import { setAgentInstructions } from '../users/agentInstructions';
import { agentInstructionsSchema } from '../../shared/agentInstructions';
import type { Area, EntityDef } from './types';

const units: EntityDef = {
    entity: 'units',
    fields: { body_weight_unit: weightUnitSchema, lift_unit: weightUnitSchema },
    ops: { update: { may: ['body_weight_unit', 'lift_unit'], some: true } },
    refs: {},
    async apply(op, { uuid }) {
        await updateUnitSettings(uuid, { bodyWeightUnit: op.body_weight_unit, liftUnit: op.lift_unit });
        return { summary: 'Changed units' };
    },
};

const instructions: EntityDef = {
    entity: 'agent_instructions',
    fields: { instructions: agentInstructionsSchema.shape.instructions },
    ops: { update: { need: ['instructions'] } },
    refs: {},
    async apply(op, { uuid }) {
        await setAgentInstructions(uuid, op.instructions);
        return { summary: 'Updated your instructions' };
    },
};

// The users columns a plan can change, including the body weight target's.
export const settings: Area = {
    group: 'settings',
    entities: [units, instructions],
    tables: [{
        table: 'users', pk: 'id', order: 0, softDelete: false, singleton: true,
        selects: [`SELECT 0 AS id, body_weight_unit, lift_unit, agent_instructions, target_weight, target_start_weight,
            target_set_at, target_celebrated_at, height_cm + 0E0 AS height_cm, gender, birth_year FROM users WHERE user_uuid = UUID_TO_BIN(?)`],
        floats: ['target_weight', 'target_start_weight'],
        derived: ['target_celebrated_at'],
    }],
};
