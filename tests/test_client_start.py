import json
import sqlite3
from unittest.mock import patch

import pytest

from scripts import client_start as start


@pytest.fixture
def client(tmp_path, monkeypatch):
    db = tmp_path / 'test.db'
    with sqlite3.connect(db) as con:
        con.execute('CREATE TABLE sample (id INTEGER)')
    monkeypatch.setenv('MEDICAL_SHOP_DB_PATH', str(db))
    for name in ('BASE_DIR', 'FRONT', 'STATE', 'VITE'):
        monkeypatch.setattr(start, name, tmp_path / name)
    start.FRONT.mkdir()
    start.VITE.touch()
    (start.FRONT / 'dist').mkdir()
    (start.FRONT / 'dist/index.html').write_text('app')
    (start.FRONT / 'src').mkdir()
    monkeypatch.setattr(start.shutil, 'which', lambda name: name)
    return db


def test_changed_files_only(client):
    with patch.object(start.subprocess, 'run') as run:
        def prepare():
            start.STATE.write_text(json.dumps(start.prepare()))
            commands = [call.args[0] for call in run.call_args_list]
            run.reset_mock()
            return commands

        assert len(prepare()) == 3
        backups = list((client.parent / 'backups').glob('*.db'))
        assert len(backups) == 1
        with sqlite3.connect(backups[0]) as con:
            assert con.execute('SELECT COUNT(*) FROM sample').fetchone() == (0,)
        assert not prepare()
        (start.FRONT / 'src/app.tsx').write_text('new')
        assert [cmd[-1] for cmd in prepare()] == ['build']
        (start.FRONT / 'dist/index.html').unlink()
        assert [cmd[-1] for cmd in prepare()] == ['build']
        (start.FRONT / 'dist/index.html').write_text('app')
        (start.FRONT / 'package-lock.json').write_text('changed')
        assert len(prepare()) == 2
        assert list((client.parent / 'backups').glob('*.db')) == backups


def test_missing_database_stops_startup(client):
    client.unlink()
    with pytest.raises(RuntimeError, match='missing'):
        start.prepare()
    assert not client.exists()


def test_failed_install_does_not_mark_success(client):
    with patch.object(start.subprocess, 'run', side_effect=OSError):
        with pytest.raises(OSError):
            start.prepare()
    assert not start.STATE.exists()
