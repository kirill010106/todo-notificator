const express = require('express');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yamljs');
const http = require('node:http');
const path = require('node:path');

try {
    const rawPort = process.argv[2] ?? '8085';
    const port = Number(rawPort);
    if (process.argv.length > 3 || !/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Invalid port: use node server.js [1..65535]');
    }

    const specPath = path.join(__dirname, 'openapi.yaml');
    YAML.load(specPath);
    const app = express();
    app.get('/openapi.yaml', (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.type('application/yaml').sendFile(specPath, { cacheControl: false });
    });
    app.use('/', swaggerUi.serve, swaggerUi.setup(null, {
        swaggerOptions: {
            url: '/openapi.yaml',
            validatorUrl: null,
            onComplete: function () {
                window.ui.oas3Actions.setSelectedServer('http://localhost:8082/api/v1');
                window.ui.oas3Actions.setSelectedServer('http://localhost:8082', '/ping:get');
            },
        },
    }));

    const server = http.createServer(app);
    server.once('error', (error) => {
        console.error(`Swagger UI failed: ${error.message}`);
        process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
        console.log(`Swagger UI: http://127.0.0.1:${port}`);
    });
} catch (error) {
    console.error(`Swagger UI failed: ${error.message}`);
    process.exitCode = 1;
}
