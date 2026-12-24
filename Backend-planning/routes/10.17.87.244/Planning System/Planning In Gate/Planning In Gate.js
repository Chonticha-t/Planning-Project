const express = require("express");
const { pool_smart } = require("../../config");
const { verifyPlanner } = require("../Auth/Auth");
const { createInGateOrderRouter } = require("./inGateOrderRouter");
const { createInGateExtraMachineRouter } = require("./inGateExtraMachine");

// 10.17.87.244 / Planning System / Planning In Gate queue order and history, and the machines opened
// during today's shift
const router = express.Router();
router.use(createInGateOrderRouter({ pool: pool_smart, verifyPlanner }));
router.use(createInGateExtraMachineRouter({ pool: pool_smart, verifyPlanner }));

module.exports = router;
