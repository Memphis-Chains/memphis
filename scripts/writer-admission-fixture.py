#!/usr/bin/env python3
"""Cooperative all-surface writer lease supervisor; fixture enrollment ONLY.

A production enrollment cannot be issued by this command. Installed old
writers/scripts/units need independently reviewed supervisor adoption and
offline drain first. Never point this fixture script at existing user data.
"""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import uuid
from writer_lease import Admission, LeaseRefused

SURFACES=["native-tui","ts-cli","ts-service","worker","backup-runner","wal-checkpoint","chain-integrity"]
PROTOCOL="memphis-writer-admission-v1"
MARKER={"version":1,"scope":"synthetic-fixture-only","protocol":PROTOCOL,"surfaces":SURFACES}
UID=os.getuid()

class Refused(Exception): pass
def require(condition,message):
    if not condition: raise Refused(message)

def private_dir(path):
    info=path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid==UID and not info.st_mode&0o077,
            "fixture directory not owner-only")

def program_digest(path):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid==UID and info.st_nlink==1 and not info.st_mode&0o077
                and bool(info.st_mode&0o100) and info.st_size<=1024*1024,"unsafe fixture program")
        value=hashlib.sha256()
        while True:
            data=os.read(fd,65536)
            if not data: break
            value.update(data)
        require(info.st_size==os.fstat(fd).st_size and info.st_mtime_ns==os.fstat(fd).st_mtime_ns,"program changed while checking")
        return value.hexdigest()
    finally: os.close(fd)

def write_once(path,value):
    temp=path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        with os.fdopen(fd,"w") as file:
            json.dump(value,file,sort_keys=True)
            file.flush();os.fsync(file.fileno())
        os.link(temp,path)
        parent=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try: os.fsync(parent)
        finally: os.close(parent)
    finally:
        temp.unlink(missing_ok=True)

def read_private(path):
    info=path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid==UID and info.st_nlink==1 and not info.st_mode&0o077
            and info.st_size<=16384,"unsafe fixture metadata")
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        with os.fdopen(fd,"rb") as file:
            data=file.read(16385)
        require(len(data)<=16384,"fixture metadata too large")
        return json.loads(data)
    except ValueError as exc:
        raise Refused("malformed fixture metadata") from exc

class Store:
    def __init__(self,path,cutover=False):
        self.root=path.absolute()
        require(self.root.resolve(strict=True)==self.root,"fixture root not canonical")
        private_dir(self.root)
        self.cutover=cutover
        self.data=self.root/("fixture-data" if cutover else "data")
        self.state=self.data/"state"
        self.programs=self.root/"programs"
        for directory in (self.data,self.state,self.programs): private_dir(directory)
        self.marker=self.state/"writer-admission.json"
        self.registry=self.state/"writer-fixture-registry.json"
        self.lock=self.state/"writers.lock"
        self.admission=Admission(self.state)
        if cutover:
            require(read_private(self.root/"enrollment.json")=={"version":1,"scope":"synthetic-fixture-only","protocol":"memphis-conversation-lease-v1","db":"state.sqlite"},"cutover fixture not enrolled")
    def enroll(self):
        require(not self.marker.exists() and not self.registry.exists() and (self.cutover or not self.lock.exists()),"fixture already enrolled or ambiguous")
        inventory={name:program_digest(self.programs/name) for name in SURFACES+["quiesce-check"]}
        if not self.cutover: self.admission.initialize()
        with self.admission.lease(True):
            write_once(self.registry,inventory)
            # Admission marker only appears after every required fixture surface
            # and lease exist. A crash mid-enroll stays ambiguous, never active.
            write_once(self.marker,MARKER)
    def verified_program(self,surface):
        require(read_private(self.marker)==MARKER,"production enrollment unavailable or incomplete")
        registry=read_private(self.registry)
        require(isinstance(registry,dict) and set(registry)==set(SURFACES+["quiesce-check"]),"incomplete writer registry")
        require(surface in registry,"unknown writer surface")
        path=self.programs/surface
        require(program_digest(path)==registry[surface],"writer program digest mismatch")
        return path
    @contextlib.contextmanager
    def lease(self,exclusive):
        with self.admission.lease(exclusive) as fd:
            yield fd
    def invoke(self,surface,args,exclusive=False):
        program=self.verified_program(surface)
        with self.lease(exclusive) as fd:
            # Recheck under the lease. A child receives the same open-file
            # description; supervisor and conforming child retain it.
            require(self.verified_program(surface)==program,"writer identity changed")
            env={"PATH":"/usr/bin:/bin","HOME":str(self.root),"LANG":"C.UTF-8","MEMPHIS_DATA_DIR":str(self.data),
                 "MEMPHIS_WRITER_ADMISSION_REQUIRED":"1","MEMPHIS_WRITER_ADMISSION_SURFACE":surface,
                 "MEMPHIS_WRITER_ADMISSION_FD":str(fd),"MEMPHIS_WRITER_ADMISSION_LOCK":str(self.lock),
                 "MEMPHIS_WRITER_ADMISSION_MODE":"exclusive" if exclusive else "shared"}
            return subprocess.call([str(program),*args],cwd=self.root,env=env,pass_fds=(fd,))

def systemd_run(args):
    """Acquire the lease inside a transient unit. Never pass an fd through D-Bus."""
    root = args.root.absolute()
    Store(root, args.cutover_fixture).verified_program(args.surface)
    command = [
        "/usr/bin/systemd-run", "--user", "--wait", "--collect", "--quiet", "--pipe",
        "--property=NoNewPrivileges=yes", "--property=UMask=0077",
        "--property=RuntimeMaxSec=90", "--property=TimeoutStopSec=5",
        "--property=KillMode=control-group", "--working-directory=" + str(root),
        "--", "/usr/bin/env", "-i", "PATH=/usr/bin:/bin", "HOME=" + str(root),
        sys.executable, "-B", str(Path(__file__).resolve()), "--root", str(root),
    ]
    if args.cutover_fixture:
        command.append("--cutover-fixture")
    return subprocess.call([*command, "run", args.surface, *args.args])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",required=True,type=Path)
    parser.add_argument("--cutover-fixture",action="store_true",help="enroll the already initialized cutover fixture on its canonical lock")
    sub=parser.add_subparsers(dest="action",required=True)
    sub.add_parser("enroll-fixture")
    for action in ("run", "systemd-run"):
        run = sub.add_parser(action)
        run.add_argument("surface", choices=SURFACES)
        run.add_argument("args", nargs=argparse.REMAINDER)
    sub.add_parser("quiesce")
    args=parser.parse_args()
    try:
        if args.action == "systemd-run":
            return systemd_run(args)
        store=Store(args.root,args.cutover_fixture)
        if args.action=="enroll-fixture":
            store.enroll();return 0
        if args.action=="quiesce":
            return store.invoke("quiesce-check",[],exclusive=True)
        return store.invoke(args.surface,args.args)
    except (Refused,LeaseRefused,OSError,ValueError) as error:
        print("writer admission refused:",str(error) if isinstance(error,(Refused,LeaseRefused)) else type(error).__name__,file=sys.stderr)
        return 75

if __name__=="__main__": raise SystemExit(main())
