"""One fixture writer lock and persistent ingress gate. Linux cooperative only."""
import contextlib
import fcntl
import json
import os
import stat
import time
from pathlib import Path


class LeaseRefused(RuntimeError): pass


def require(ok, message):
    if not ok: raise LeaseRefused(message)


def private_dir(path):
    info=path.lstat()
    require(path.resolve(strict=True)==path and stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and not info.st_mode&0o077,
            'unsafe lease directory')


class Admission:
    def __init__(self,state: Path):
        self.state=state
        self.writer=state/'writers.lock'
        self.gate=state/'writer-ingress.lock'
        self.record=state/'writer-ingress.json'
        private_dir(state)

    def initialize(self):
        # Never repair or recreate missing enrollment artifacts implicitly.
        for path in (self.writer,self.gate):
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_RDWR,0o600)
            os.fsync(fd);os.close(fd)
        self._switch_record('open',initial=True)

    def _switch_record(self,mode,initial=False):
        import uuid
        temp=self.state/('.ingress-'+uuid.uuid4().hex)
        fd=os.open(temp,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
        try:
            with os.fdopen(fd,'w') as stream:
                json.dump({'version':1,'mode':mode},stream);stream.flush();os.fsync(stream.fileno())
            if initial: os.link(temp,self.record)
            else: os.replace(temp,self.record)
            parent=os.open(self.state,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try: os.fsync(parent)
            finally: os.close(parent)
        finally: temp.unlink(missing_ok=True)

    @contextlib.contextmanager
    def _open_lock(self,path,exclusive,wait=False):
        fd=os.open(path,os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK)
        try:
            info=os.fstat(fd); match=path.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid() and info.st_nlink==1 and not info.st_mode&0o077 and (info.st_dev,info.st_ino)==(match.st_dev,match.st_ino), 'unsafe or replaced lease inode')
            try: fcntl.flock(fd,(fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)|(0 if wait else fcntl.LOCK_NB))
            except BlockingIOError as exc: raise LeaseRefused('writer lease busy; no code pointer change or quiescence') from exc
            match=path.lstat()
            require((match.st_dev,match.st_ino)==(info.st_dev,info.st_ino),'lease changed during acquisition')
            yield fd
        finally: os.close(fd)

    def mode(self):
        fd=os.open(self.record,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as stream:
            meta=os.fstat(stream.fileno()); require(stat.S_ISREG(meta.st_mode) and meta.st_uid==os.getuid() and meta.st_nlink==1 and not meta.st_mode&0o077 and meta.st_size<=128,'unsafe ingress record')
            try: value=json.loads(stream.read(129))
            except ValueError as exc: raise LeaseRefused('malformed ingress record') from exc
        require(value in ({'version':1,'mode':'open'},{'version':1,'mode':'closed'}),'invalid ingress record')
        return value['mode']

    @contextlib.contextmanager
    def lease(self,exclusive):
        # Writer checks gate and obtains shared lock atomically with respect
        # to close; release gate BEFORE executing so active writer can drain.
        if exclusive:
            with self._open_lock(self.writer,True) as fd: yield fd
            return
        stack=contextlib.ExitStack()
        try:
            with self._open_lock(self.gate,False):
                require(self.mode()=='open','writer ingress closed for maintenance')
                fd=stack.enter_context(self._open_lock(self.writer,False))
            yield fd
        finally: stack.close()

    @contextlib.contextmanager
    def _drained(self, seconds):
        end = time.monotonic() + seconds
        with contextlib.ExitStack() as stack:
            while True:
                try:
                    fd = stack.enter_context(self.lease(True))
                    break
                except LeaseRefused as exc:
                    if 'writer lease busy' not in str(exc):
                        raise
                    if time.monotonic() >= end:
                        raise LeaseRefused('drain timeout; ingress remains closed, no process killed') from exc
                    time.sleep(min(.05, max(0, end - time.monotonic())))
            yield fd

    @contextlib.contextmanager
    def _maintenance(self, seconds, reopen):
        require(isinstance(seconds, (int, float)) and 0 <= seconds <= 120,
                'invalid bounded drain timeout')
        # Hold ingress through the drain and any command. A concurrent
        # maintenance request must neither take over nor reopen this window.
        with self._open_lock(self.gate, True):
            mode = self.mode()
            if reopen:
                require(mode == 'open', 'ingress already closed for maintenance')
            if mode == 'open':
                self._switch_record('closed')
            # A timeout leaves the durable record closed for manual recovery.
            with self._drained(seconds):
                try:
                    yield
                finally:
                    if reopen:
                        self._switch_record('open')

    def close_and_drain(self, seconds):
        with self._maintenance(seconds, reopen=False):
            pass

    def window(self, seconds):
        return self._maintenance(seconds, reopen=True)

    def reopen(self):
        with self._open_lock(self.gate,True):
            with self.lease(True):
                require(self.mode()=='closed','ingress not closed')
                self._switch_record('open')
