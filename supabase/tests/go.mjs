// Runs a test file and prints only the message of an uncaught error.
process.on('uncaughtException', (e) => { console.log('ERROR', e.message, '\n  where:', (e.where || '').slice(0, 300), '\n  query:', (e.query || '').slice(0, 200)); process.exit(1); });
process.on('unhandledRejection', (e) => { console.log('ERROR', e.message, '\n  where:', (e.where || '').slice(0, 300), '\n  query:', (e.query || '').slice(0, 200)); process.exit(1); });
await import('./' + process.argv[2]);
