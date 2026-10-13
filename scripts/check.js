// Syntax check for every server module, shared script and inline page script.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'); let bad = 0;
const js = ['server.js', ...fs.readdirSync(path.join(root, 'lib')).map(f => 'lib/' + f), 'public/hub.js', 'public/library.js', ...fs.readdirSync(path.join(root, 'public/games')).filter(f => f.endsWith('.js')).map(f => 'public/games/' + f)];
for (const f of js) { try { execFileSync(process.execPath, ['--check', path.join(root, f)], { stdio: 'pipe' }) } catch (e) { bad++; console.error('✖', f, String(e.stderr).split('\n').slice(0, 5).join('\n')) } }
const pages = ['public/index.html', 'public/hub.html', 'public/shop.html', 'public/admin.html', 'public/arcade.html', ...fs.readdirSync(path.join(root, 'public/games')).filter(f => f.endsWith('.html')).map(f => 'public/games/' + f)];
for (const f of pages) { const h = fs.readFileSync(path.join(root, f), 'utf8'), re = /<script>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(h))) { try { new Function(m[1]) } catch (e) { bad++; console.error('✖', f, e.message) } } }
console.log(bad ? bad + ' problem(s)' : 'All ' + (js.length + pages.length) + ' files OK'); process.exit(bad ? 1 : 0);
